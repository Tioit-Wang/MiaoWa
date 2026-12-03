//! 妙蛙写作 · 本地数据核心
//!
//! 一个只用 stdin/stdout 的 JSON 行协议进程：
//!   请求  {"id":1,"cmd":"list_books","args":{}}
//!   响应  {"id":1,"ok":true,"data":...} / {"id":1,"ok":false,"error":"..."}
//!
//! 存储布局（--data-dir 指定）：
//!   books/<bookId>.json          整本书（章节 + 角色 + 设定）
//!   snapshots/<bookId>/<ts>.json 手动/自动快照（整本书，旧的兼容路径，保持不动）
//!   book-versions/<bookId>/<chapterId>/<version>.json 章节完整版本（见 chapter_versions.rs）
//!   trash/                       软删除

mod chapter_versions;

use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn now_iso() -> String {
    let ms = now_ms();
    let secs = (ms / 1000) as i64;
    // 简易 UTC 日期（本地应用只需稳定的排序键）
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let mut y = 1970;
    let mut d = days;
    loop {
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let yd = if leap { 366 } else { 365 };
        if d >= yd {
            d -= yd;
            y += 1;
        } else {
            break;
        }
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let months = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut mo = 0;
    while mo < 12 && d >= months[mo] {
        d -= months[mo] as i64;
        mo += 1;
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y,
        mo + 1,
        d + 1,
        h,
        mi,
        s
    )
}

fn new_id(prefix: &str) -> String {
    format!("{}{}", prefix, now_ms())
}

fn meta_of(book: &Value) -> Value {
    let chapters = book["chapters"].as_array().cloned().unwrap_or_default();
    let words: i64 = chapters
        .iter()
        .map(|c| c["words"].as_i64().unwrap_or(0))
        .sum();
    json!({
        "id": book["id"],
        "title": book["title"],
        "genre": book["genre"],
        "color": book["color"],
        "status": book["status"],
        "summary": book["summary"],
        "place": book["place"],
        "createdAt": book["createdAt"],
        "updatedAt": book["updatedAt"],
        "rev": book["rev"].as_i64().unwrap_or(0),
        "chapters": chapters.len(),
        "words": words,
        "roles": book["roles"].as_array().map(|a| a.len()).unwrap_or(0),
        "lore": book["lore"].as_array().map(|a| a.len()).unwrap_or(0),
    })
}

fn books_dir(data: &Path) -> PathBuf {
    data.join("books")
}

fn book_path(data: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id == "." || id.contains('/') || id.contains('\\') || id.contains(':') || id.contains("..") || id.chars().any(char::is_control) {
        return Err("非法的书籍 id".into());
    }
    Ok(books_dir(data).join(format!("{id}.json")))
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("读取失败 {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("解析失败 {}: {e}", path.display()))
}

/// 这本书是否被删过（delete_book 会把它移到 trash/<id>-<ts>.json）。
/// 用它区分「从没存在过」（种 demo / 外部导入，允许首写）和「被删了」（拒绝写回）。
fn in_trash(data: &Path, id: &str) -> bool {
    let prefix = format!("{id}-");
    if let Ok(rd) = fs::read_dir(data.join("trash")) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&prefix) && name.ends_with(".json") {
                return true;
            }
        }
    }
    false
}

// Each sidecar is sequential, but separate app instances may open the same data directory.
// Hold this OS lock across the rev check and the complete book/version transaction.
fn library_lock(data: &Path, shared: bool) -> Result<File, String> {
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(data.join(".books.lock")).map_err(|e| format!("无法打开书库锁：{e}"))?;
    let locked = if shared { file.lock_shared() } else { file.lock() };
    locked.map_err(|e| format!("无法锁定书库：{e}"))?;
    Ok(file)
}

fn explicit_chapter(args: &Value) -> Option<&str> {
    args["chapterId"].as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn write_atomic(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("建目录失败: {e}"))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入失败: {e}"))?;
    // Export first flushes the open editor. A failed replacement must not unlink its old book.
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("落盘失败: {e}")
    })
}

/// 正文说到底是含 HTML 标签的一串字符。字数按「去掉标签、去掉空白后的字符数」算，
/// 与渲染层 `textLen(innerText)` 的口径一致，避免两边数字对不上。
fn count_words(content: &str) -> i64 {
    let mut out = String::with_capacity(content.len());
    let mut in_tag = false;
    for ch in content.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.chars().filter(|c| !c.is_whitespace()).count() as i64
}

/// 把书规整成 docs/DATA-MODEL.md 里写的样子。
/// 这里只做「补默认值 + 纠正明显非法值」，绝不删用户写的内容。
fn norm_book(mut book: Value) -> Value {
    if !book.is_object() {
        book = json!({});
    }
    for key in ["chapters", "roles", "lore"] {
        if book[key].as_array().is_none() {
            book[key] = json!([]);
        }
    }
    if book["title"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) {
        book["title"] = json!("未命名");
    }
    // rev 是写书的乐观锁版本号；老文件没有就当 0
    if !book["rev"].is_i64() {
        book["rev"] = json!(0);
    }
    if !matches!(book["dailyWordGoal"].as_u64(), Some(0..=1_000_000)) {
        book["dailyWordGoal"] = json!(0);
    }

    // ---- 章节 ----
    let mut last_vol = String::from("卷一");
    if let Some(chapters) = book["chapters"].as_array_mut() {
        for (i, c) in chapters.iter_mut().enumerate() {
            if !c.is_object() {
                *c = json!({});
            }
            if c["id"].as_str().map(|s| s.is_empty()).unwrap_or(true) {
                c["id"] = json!(format!("c{}", i + 1));
            }
            if c["title"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) {
                c["title"] = json!(format!("第 {} 章", i + 1));
            }
            // vol 空则继承上一章，再空就补「卷一」
            let vol = c["vol"].as_str().unwrap_or("").trim().to_string();
            let vol = if vol.is_empty() { last_vol.clone() } else { vol };
            last_vol = vol.clone();
            c["vol"] = json!(vol);

            // 旧 revise 与未知值都按草稿迁移；旧 final 仍是定稿，并非发布。
            let state = c["state"].as_str().filter(|s| chapter_state(s)).unwrap_or("draft");
            c["state"] = json!(state);

            // content 统一成字符串，并重算字数（不信任客户端传来的 words）
            c["content"] = json!(normalized_content(c["content"].as_str().unwrap_or("")));
            c["words"] = json!(count_words(c["content"].as_str().unwrap_or("")));
        }
    }

    // ---- 角色 ----
    if let Some(roles) = book["roles"].as_array_mut() {
        for (i, r) in roles.iter_mut().enumerate() {
            if !r.is_object() {
                *r = json!({});
            }
            if r["id"].as_str().map(|s| s.is_empty()).unwrap_or(true) {
                r["id"] = json!(format!("r{}", i + 1));
            }
            if r["name"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) {
                r["name"] = json!(format!("角色 {}", i + 1));
            }
            if !r["main"].is_boolean() {
                r["main"] = json!(false);
            }
            for key in ["sub", "intro", "personality"] {
                if !r[key].is_string() {
                    r[key] = json!("");
                }
            }
            if r["states"].as_array().is_none() {
                r["states"] = json!([]);
            }
            if let Some(states) = r["states"].as_array_mut() {
                states.retain(|s| s["text"].as_str().map(|t| !t.trim().is_empty()).unwrap_or(false));
                for s in states.iter_mut() {
                    if !s.is_object() {
                        *s = json!({});
                    }
                    if s["cat"].as_str().map(|c| c.is_empty()).unwrap_or(true) {
                        s["cat"] = json!("位置");
                    }
                    if !s["ch"].is_string() {
                        s["ch"] = json!("");
                    }
                }
            }
        }
    }

    // ---- 设定 ----
    if let Some(lore) = book["lore"].as_array_mut() {
        for (i, l) in lore.iter_mut().enumerate() {
            if !l.is_object() {
                *l = json!({});
            }
            if l["id"].as_str().map(|s| s.is_empty()).unwrap_or(true) {
                l["id"] = json!(format!("l{}", i + 1));
            }
            if l["name"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) {
                l["name"] = json!(format!("设定 {}", i + 1));
            }
            if !l["cat"].is_string() {
                l["cat"] = json!("物品");
            }
            if !l["desc"].is_string() {
                l["desc"] = json!("");
            }
            if l["aliases"].as_array().is_none() {
                l["aliases"] = json!([]);
            }
        }
    }

    book
}

fn chapter_state(state: &str) -> bool {
    matches!(state, "draft" | "final" | "published")
}

fn normalized_content(content: &str) -> String {
    content.replace("<p><br></p>", "").replace("<p><br/></p>", "")
        .replace("<br>", "").replace("<br/>", "").trim().to_string()
}

fn disk_rev(book: &Value) -> i64 {
    book["rev"].as_i64().unwrap_or(0)
}

fn check_rev(current: i64, expected: i64) -> Result<(), String> {
    if current != expected {
        return Err(format!("conflict: 这本书已被别处修改（磁盘 rev={current}，期望 rev={expected}）"));
    }
    Ok(())
}

fn stamp_book(book: &mut Value, rev: i64) -> Result<(), String> {
    book["rev"] = json!(rev.checked_add(1).ok_or("作品 rev 超出上限")?);
    book["updatedAt"] = json!(now_iso());
    Ok(())
}

fn validate_chapter_write(previous: Option<&Value>, next: &Value, explicit: Option<&str>) -> Result<(), String> {
    let mut saved = HashMap::new();
    if let Some(chapters) = previous.and_then(|book| book["chapters"].as_array()) {
        for c in chapters {
            saved.entry(c["id"].as_str().unwrap_or_default()).or_insert(c);
        }
    }
    for c in next["chapters"].as_array().into_iter().flatten() {
        let id = c["id"].as_str().unwrap_or_default();
        if let Some(old) = saved.get(id) {
            if old["state"] != c["state"] {
                return Err("章节状态只能由作者单独切换".into());
            }
            if old["state"] == "published" && (explicit == Some(id)
                || ["content", "title", "synopsis", "vol"].iter().any(|key| old[*key] != c[*key])) {
                return Err("发布章节不可编辑，请先切换为草稿或定稿".into());
            }
        } else if c["state"] == "published" || (previous.is_some() && c["state"] != "draft") {
            // 保留首写／种子中既有的定稿，普通写入不能创建并直接发布。
            return Err("新章节必须先保存为草稿，再由作者切换状态".into());
        }
    }
    Ok(())
}

/// 从 JSON 里取整数参数（数字字符串也认），缺省或非法时用 `default`。
fn int_arg(v: &Value, default: i64) -> i64 {
    if let Some(n) = v.as_i64() {
        return n;
    }
    if let Some(f) = v.as_f64() {
        return f as i64;
    }
    v.as_str()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(default)
}

/// 章节版本的三段式收口：先算 → 先落版本 → 再落书 → 版本才算数。
///
/// 顺序是刻意的。版本先落盘，所以「书写成功了但历史没存」不可能出现；写书失败时
/// `Pending` 没被 `keep`，析构会把本次新建的版本删掉，所以也不会出现幽灵版本。
/// 任何一步出错都返回 `Err`，调用方得到的是「这次保存失败」，不会出现
/// 「正文已经更新却报未写入」或「报成功却没有历史」的中间态。
fn write_book_with_versions(
    data: &Path,
    path: &Path,
    book: &Value,
    previous: Option<&Value>,
    explicit: Option<&str>,
    source: Option<chapter_versions::Source>,
) -> Result<(), String> {
    let book_id = book["id"].as_str().unwrap_or("");
    // 状态命令复用事务入口，但不产生正文版本。
    let Some(source) = source else {
        return write_atomic(path, book);
    };
    let targets = chapter_versions::plan(previous, book, explicit);
    if matches!(source, chapter_versions::Source::Restore(_)) && targets.len() != 1 {
        return Err("无法为恢复的章节追加版本".into());
    }

    if targets.is_empty() {
        return write_atomic(path, book);
    }
    let (_saved, pending) = chapter_versions::commit(data, book_id, &targets, source, book["updatedAt"].as_str())
        .map_err(|e| format!("章节版本未保存，本次改动没有写入：{e}"))?;
    write_atomic(path, book).map_err(|e| {
        // `pending` 在这里随作用域结束被丢掉 → 本次落的版本自动回滚
        format!("写入失败（章节版本已回滚）：{e}")
    })?;
    pending.keep();
    Ok(())
}

/// `list_books` intentionally skips damaged files. Restore must fail closed instead:
/// even a deleted book or an unreadable/orphaned history is existing library data.
fn check_import_target(data: &Path) -> Result<Value, String> {
    let inspect = |path: &Path, directory: bool| -> Result<bool, String> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(format!("无法检查目标库：{e}")),
        };
        if meta.file_type().is_symlink() || (directory && !meta.is_dir()) {
            return Err("目标库包含非普通目录或链接，不能导入".into());
        }
        Ok(true)
    };
    inspect(data, true)?;
    for name in ["books", "snapshots", "book-versions", "trash"] {
        let dir = data.join(name);
        if inspect(&dir, true)? && fs::read_dir(&dir).map_err(|e| e.to_string())?.next().is_some() {
            return Err(format!("目标库不干净：{name} 中已有数据，请使用新的空书库"));
        }
    }
    let skills = data.join("skills");
    if inspect(&skills, true)? && inspect(&skills.join(".enabled.json"), false)? {
        return Err("目标库已有按书技能清单，请使用新的空书库".into());
    }
    Ok(json!({"clean": true}))
}

fn handle(data: &Path, cmd: &str, args: &Value) -> Result<Value, String> {
    let _lock = match cmd {
        "create_book" | "write_book" | "delete_book" | "set_chapter_state" | "restore_chapter_version" => {
            Some(library_lock(data, false)?)
        }
        "read_daily_chapter_pairs" | "list_chapter_versions" | "read_chapter_version" => {
            Some(library_lock(data, true)?)
        }
        _ => None,
    };
    match cmd {
        "backup_check_clean" => check_import_target(data),
        "ping" => Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "dataDir": data.display().to_string(),
        })),

        "list_books" => {
            let dir = books_dir(data);
            fs::create_dir_all(&dir).ok();
            let mut list: Vec<Value> = vec![];
            if let Ok(rd) = fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("json") {
                        continue;
                    }
                    if let Ok(book) = read_json(&p) {
                        list.push(meta_of(&book));
                    }
                }
            }
            list.sort_by(|a, b| {
                let ka = a["updatedAt"].as_str().unwrap_or("");
                let kb = b["updatedAt"].as_str().unwrap_or("");
                kb.cmp(ka)
            });
            Ok(json!(list))
        }

        "read_book" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            read_json(&book_path(data, id)?).map(norm_book)
        }

        "create_book" => {
            let title = args["title"].as_str().unwrap_or("未命名作品").to_string();
            let genre = args["genre"].as_str().unwrap_or("未分类").to_string();
            let color = args["color"].as_str().unwrap_or("#2F4356").to_string();
            let status = match args["status"].as_str() {
                Some(s @ ("构思中" | "连载中" | "已完成")) => s.to_string(),
                _ => "构思中".to_string(),
            };
            let id = new_id("b");
            let ts = now_iso();
            let mut book = json!({
                "id": id.clone(),
                "title": title,
                "genre": genre,
                "color": color,
                "status": status,
                "place": "卷一",
                "createdAt": ts,
                "updatedAt": ts,
                "rev": 1,
                "chapters": [{
                    "id": format!("c{}", now_ms()),
                    "vol": "卷一",
                    "title": "第一章",
                    "state": "draft",
                    "content": "",
                    "words": 0
                }],
                "roles": [],
                "lore": []
            });
            if let Some(summary) = args["summary"].as_str() {
                book["summary"] = json!(summary);
            }
            let book = norm_book(book);
            write_book_with_versions(
                data,
                &book_path(data, &id)?,
                &book,
                None,
                explicit_chapter(args),
                Some(chapter_versions::Source::from_write_args(args)),
            )?;
            Ok(book)
        }

        // 写书带乐观锁：
        //   · 书被删过（trash 里有同 id 的备份）→ 拒绝写回，不让作品复活；
        //     从没存在过的 id 仍允许首写（种 demo / 外部导入走这条路）；
        //   · 传了 expectedRev 且与磁盘 rev 不一致 → conflict，让调用方重读重来；
        //   · 每次成功写入 rev 自增，返回的 meta 带最新 rev 与 updatedAt，
        //     客户端据此把本地 rev 推进（renderer 无需自己算）。
        "write_book" => {
            let mut book = args["book"].clone();
            let id = book["id"].as_str().ok_or("缺少 book.id")?.to_string();
            let path = book_path(data, &id)?;
            // 规整后再比对章节：上一版和这一版用同一把尺子，脏字段不会造假版本
            let on_disk = match fs::symlink_metadata(&path) {
                Ok(_) => Some(norm_book(read_json(&path)?)),
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(e) => return Err(format!("无法检查作品：{e}")),
            };
            if on_disk.is_none() && in_trash(data, &id) {
                return Err(format!("书不存在或已被删除：{id}（拒绝写回已删除的作品）"));
            }
            let current = on_disk.as_ref().map(disk_rev).unwrap_or(0);
            if let Some(expected) = args["expectedRev"].as_i64() {
                check_rev(current, expected)?;
            }
            let next_from = current.max(disk_rev(&book));
            stamp_book(&mut book, next_from)?;
            if book["createdAt"].as_str().map(|s| s.is_empty()).unwrap_or(true) {
                if let Some(created) = on_disk.as_ref().and_then(|b| b["createdAt"].as_str()) {
                    book["createdAt"] = json!(created);
                }
            }
            let book = norm_book(book);
            let explicit = explicit_chapter(args);
            validate_chapter_write(on_disk.as_ref(), &book, explicit)?;
            write_book_with_versions(data, &path, &book, on_disk.as_ref(), explicit,
                Some(chapter_versions::Source::from_write_args(args)))?;
            Ok(meta_of(&book))
        }

        "set_chapter_state" | "restore_chapter_version" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let chapter_id = args["chapterId"].as_str().ok_or("缺少 chapterId")?;
            let expected = args["expectedRev"].as_i64().ok_or("缺少或非法的 expectedRev")?;
            let path = book_path(data, id)?;
            let previous = norm_book(read_json(&path)?);
            let current = disk_rev(&previous);
            check_rev(current, expected)?;
            let mut book = previous.clone();
            let chapter = book["chapters"].as_array_mut().unwrap().iter_mut()
                .find(|c| c["id"].as_str() == Some(chapter_id)).ok_or("找不到章节")?;
            let (explicit, source) = if cmd == "set_chapter_state" {
                let state = args["state"].as_str().filter(|s| chapter_state(s))
                    .ok_or("章节状态必须是 draft / final / published")?;
                chapter["state"] = json!(state);
                (None, None)
            } else {
                if chapter["state"] == "published" {
                    return Err("发布章节不可恢复，请先切换为草稿或定稿".into());
                }
                let version = args["version"].as_u64().filter(|v| *v > 0).ok_or("缺少或非法的 version")?;
                let historical = chapter_versions::read(data, id, chapter_id, version)?;
                let content = normalized_content(historical["content"].as_str().ok_or("历史版本正文缺失")?);
                chapter["words"] = json!(count_words(&content));
                chapter["content"] = json!(content);
                (Some(chapter_id), Some(chapter_versions::Source::Restore(version)))
            };
            stamp_book(&mut book, current)?;
            write_book_with_versions(data, &path, &book, Some(&previous), explicit, source)?;
            Ok(meta_of(&book))
        }

        "delete_book" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let src = book_path(data, id)?;
            if !src.exists() {
                return Err("书不存在".into());
            }
            if let Some(expected) = args["expectedRev"].as_i64() {
                let current = read_json(&src)?;
                if current["rev"].as_i64().unwrap_or(0) != expected {
                    return Err("conflict: 作品已更改，请重新读取后再删除".into());
                }
            }
            let trash = data.join("trash");
            fs::create_dir_all(&trash).ok();
            let dst = trash.join(format!("{id}-{}.json", now_ms()));
            fs::rename(&src, &dst).map_err(|e| format!("移到回收站失败: {e}"))?;
            Ok(json!({ "moved": dst.display().to_string() }))
        }

        "snapshot" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let label = args["label"].as_str().unwrap_or("手动快照");
            let book = read_json(&book_path(data, id)?)?;
            let dir = data.join("snapshots").join(id);
            fs::create_dir_all(&dir).ok();
            let ts = now_ms();
            let payload = json!({
                "at": now_iso(),
                "label": label,
                "book": book
            });
            write_atomic(&dir.join(format!("{ts}.json")), &payload)?;
            Ok(json!({ "name": format!("{ts}.json"), "at": payload["at"] }))
        }

        "list_snapshots" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let dir = data.join("snapshots").join(id);
            let mut out: Vec<Value> = vec![];
            if let Ok(rd) = fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("json") {
                        continue;
                    }
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
                    if let Ok(v) = read_json(&p) {
                        out.push(json!({
                            "name": name,
                            "at": v["at"],
                            "label": v["label"],
                        }));
                    }
                }
            }
            out.sort_by(|a, b| {
                let ka = a["at"].as_str().unwrap_or("");
                let kb = b["at"].as_str().unwrap_or("");
                kb.cmp(ka)
            });
            Ok(json!(out))
        }

        "read_snapshot" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let name = args["name"].as_str().ok_or("缺少 name")?;
            if name.contains('/') || name.contains('\\') || name.contains("..") {
                return Err("非法快照名".into());
            }
            let p = data.join("snapshots").join(id).join(name);
            let v = read_json(&p)?;
            Ok(v["book"].clone())
        }

        "stats" => {
            let dir = books_dir(data);
            let mut count = 0;
            let mut words = 0;
            if let Ok(rd) = fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    if let Ok(book) = read_json(&entry.path()) {
                        count += 1;
                        words += meta_of(&book)["words"].as_i64().unwrap_or(0);
                    }
                }
            }
            Ok(json!({ "books": count, "words": words }))
        }

        "read_daily_chapter_pairs" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let from = args["from"].as_str().ok_or("缺少 from")?;
            let to = args["to"].as_str().ok_or("缺少 to")?;
            let book = norm_book(read_json(&book_path(data, id)?)?);
            let pairs = chapter_versions::daily_pairs(data, id, &book, from, to)?;
            Ok(json!({"rev": disk_rev(&book), "pairs": pairs}))
        }

        // 章节完整版本：只读，不动当前正文。翻页从最新往前，`total` 是该章所有版本数。
        "list_chapter_versions" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let chapter_id = args["chapterId"].as_str().ok_or("缺少 chapterId")?;
            let page = int_arg(&args["page"], 1);
            let page_size = int_arg(&args["pageSize"], 20);
            chapter_versions::list(data, id, chapter_id, page, page_size)
        }

        // 读回某个版本的完整章节（形状与 book.chapters[] 里的一章相同）。
        "read_chapter_version" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let chapter_id = args["chapterId"].as_str().ok_or("缺少 chapterId")?;
            let version = int_arg(&args["version"], 0);
            if version < 1 {
                return Err("缺少或非法的 version".into());
            }
            chapter_versions::read(data, id, chapter_id, version as u64)
        }

        other => Err(format!("未知命令: {other}")),
    }
}

fn main() {
    let mut data_dir = String::from(".");
    let mut args: BTreeMap<String, String> = BTreeMap::new();
    for a in std::env::args().skip(1) {
        if let Some(rest) = a.strip_prefix("--data-dir=") {
            data_dir = rest.to_string();
        } else if let Some(rest) = a.strip_prefix("--") {
            let mut it = rest.splitn(2, '=');
            let k = it.next().unwrap_or("").to_string();
            let v = it.next().unwrap_or("").to_string();
            args.insert(k, v);
        }
    }
    if let Some(v) = args.get("data-dir") {
        data_dir = v.clone();
    }

    let data = PathBuf::from(&data_dir);
    fs::create_dir_all(books_dir(&data)).ok();
    fs::create_dir_all(data.join("snapshots")).ok();
    fs::create_dir_all(data.join("trash")).ok();
    fs::create_dir_all(chapter_versions::root(&data)).ok();

    let stdin = io::stdin();
    let mut out = io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let line = line.trim().to_string();
        if line.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let _ = writeln!(
                    out,
                    "{}",
                    json!({ "id": 0, "ok": false, "error": format!("请求不是合法 JSON: {e}") })
                );
                let _ = out.flush();
                continue;
            }
        };
        let id = req["id"].clone();
        let cmd = req["cmd"].as_str().unwrap_or("").to_string();
        let args = req["args"].clone();
        let resp = match handle(&data, &cmd, &args) {
            Ok(data) => json!({ "id": id, "ok": true, "data": data }),
            Err(err) => json!({ "id": id, "ok": false, "error": err }),
        };
        let _ = writeln!(out, "{}", resp);
        let _ = out.flush();
    }
    let _ = Map::new(); // 保持 use 不被裁剪（serde_json::Map 用于未来扩展）
}
