//! 妙蛙写作 · 本地数据核心
//!
//! 一个只用 stdin/stdout 的 JSON 行协议进程：
//!   请求  {"id":1,"cmd":"list_books","args":{}}
//!   响应  {"id":1,"ok":true,"data":...} / {"id":1,"ok":false,"error":"..."}
//!
//! 存储布局（--data-dir 指定）：
//!   books/<bookId>.json          整本书（章节 + 角色 + 设定）
//!   snapshots/<bookId>/<ts>.json 手动/自动快照
//!   trash/                       软删除

use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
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
        "place": book["place"],
        "createdAt": book["createdAt"],
        "updatedAt": book["updatedAt"],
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
    if id.is_empty() || id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err("非法的书籍 id".into());
    }
    Ok(books_dir(data).join(format!("{id}.json")))
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("读取失败 {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("解析失败 {}: {e}", path.display()))
}

fn write_atomic(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("建目录失败: {e}"))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入失败: {e}"))?;
    if path.exists() {
        fs::remove_file(path).ok();
    }
    fs::rename(&tmp, path).map_err(|e| format!("落盘失败: {e}"))
}

fn norm_book(mut book: Value) -> Value {
    if book["chapters"].as_array().is_none() {
        book["chapters"] = json!([]);
    }
    if book["roles"].as_array().is_none() {
        book["roles"] = json!([]);
    }
    if book["lore"].as_array().is_none() {
        book["lore"] = json!([]);
    }
    for c in book["chapters"].as_array_mut().unwrap() {
        let content = c["content"].as_str().unwrap_or("").to_string();
        let words = content
            .chars()
            .filter(|ch| !ch.is_whitespace())
            .count() as i64;
        c["words"] = json!(words);
    }
    book
}

fn handle(data: &Path, cmd: &str, args: &Value) -> Result<Value, String> {
    match cmd {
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
            let id = new_id("b");
            let ts = now_iso();
            let book = json!({
                "id": id,
                "title": title,
                "genre": genre,
                "color": color,
                "status": "构思中",
                "place": "卷一",
                "createdAt": ts,
                "updatedAt": ts,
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
            write_atomic(&book_path(data, &id)?, &book)?;
            Ok(book)
        }

        "write_book" => {
            let mut book = args["book"].clone();
            let id = book["id"].as_str().ok_or("缺少 book.id")?.to_string();
            book["updatedAt"] = json!(now_iso());
            let book = norm_book(book);
            write_atomic(&book_path(data, &id)?, &book)?;
            Ok(meta_of(&book))
        }

        "delete_book" => {
            let id = args["id"].as_str().ok_or("缺少 id")?;
            let src = book_path(data, id)?;
            if !src.exists() {
                return Err("书不存在".into());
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
