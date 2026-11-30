//! 章节完整版本历史（只做章节，不碰旧的整书快照）。
//!
//! 触发点固定为 `create_book` / `write_book`：
//!   · 新建的章节、内容/属性有更动的章节 → 落一份完整章节 JSON；
//!   · `args.chapterId` 显式点名的章节 → 即使没变也落一份（编辑器自动保存走这条路）；
//!   · 只改角色/设定（章节一个字没动）→ 一条版本都不落。
//!
//! 存储布局（`<data>` 即 `--data-dir`）：
//!   book-versions/<bookId>/<chapterId>/<version>.json
//! 文件是信封，正文原样保存在 `chapter` 里：
//!   { "version": 3, "savedAt": "2025-01-01T00:00:00Z", "chapter": { ...完整章节... } }
//!
//! 与写书的契约（`plan` → `commit` → 写书 → `Pending::keep`）：
//!   · 版本**先落盘，书后落盘**。任何一步失败都返回 `Err`，调用方**不能**再把这次写书当成功；
//!   · `commit` 拿到的 `Pending` 如果没被 `keep`（提前返回 / panic），析构时会把本次新建的
//!     版本文件删掉——所以写书失败不会留下「正文没存却多了历史」的幽灵版本；
//!   · 反过来「书存好了但历史没存」也不可能：历史没存成就压根没轮到写书；
//!   · 原稿（老库改造前的正文）总是先于新正文落盘，进程中途被杀也只会多出历史，不会丢原稿。
//!
//! 其它硬约定：
//!   · 路径安全：bookId / chapterId 直接当目录名，含 `/`、`\`、`..` 一律拒绝；
//!   · 唯一性：版本号靠 `create_new` 抢号，同毫秒、多进程并发写同一章也不会互相覆盖；
//!     写版本不依赖 `rename`（Windows 上目标被占用时 rename 会失败），直接写占到的号。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};

use crate::now_iso;

/// 单页最多返回多少条，挡住 `pageSize=100000` 这种请求。
const MAX_PAGE_SIZE: i64 = 200;

/// 所有章节版本的根目录。
pub fn root(data: &Path) -> PathBuf {
    data.join("book-versions")
}

/// 目录名安全：空、`.`、`..`、带分隔符或控制字符的一律不要。
fn safe_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && !seg.contains('/')
        && !seg.contains('\\')
        && !seg.contains('\0')
        && !seg.chars().any(|c| c.is_control())
}

fn chapter_dir(data: &Path, book_id: &str, chapter_id: &str) -> Result<PathBuf, String> {
    if !safe_segment(book_id) {
        return Err(format!("非法的书籍 id：{book_id}"));
    }
    if !safe_segment(chapter_id) {
        return Err(format!("非法的章节 id：{chapter_id}"));
    }
    Ok(root(data).join(book_id).join(chapter_id))
}

fn version_path(dir: &Path, version: u64) -> PathBuf {
    dir.join(format!("{version:08}.json"))
}

/// 目录里已有的版本号（升序）。目录不存在就是空。
fn existing(dir: &Path) -> Vec<u64> {
    let mut out: Vec<u64> = vec![];
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".json") {
                if let Ok(v) = stem.parse::<u64>() {
                    out.push(v);
                }
            }
        }
    }
    out.sort_unstable();
    out
}

fn read_envelope(dir: &Path, version: u64) -> Result<Value, String> {
    let path = version_path(dir, version);
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("读取章节版本失败 {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("解析章节版本失败 {}: {e}", path.display()))
}

/// 落一份版本，返回抢到的版本号与文件路径（路径给回滚用）。
fn save(dir: &Path, chapter: &Value) -> Result<(u64, PathBuf), String> {
    fs::create_dir_all(dir).map_err(|e| format!("建章节版本目录失败: {e}"))?;
    let mut version = existing(dir).last().copied().unwrap_or(0) + 1;
    let saved_at = now_iso();
    let mut clashes = 0u32;
    loop {
        let path = version_path(dir, version);
        // create_new 是跨进程的原子占位：抢到号才写，抢不到就试下一个号。
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                let envelope = json!({
                    "version": version,
                    "savedAt": saved_at,
                    "chapter": chapter,
                });
                let text = serde_json::to_string_pretty(&envelope)
                    .map_err(|e| format!("序列化章节版本失败: {e}"))?;
                file.write_all(text.as_bytes())
                    .and_then(|_| file.flush())
                    .map_err(|e| {
                        // 写坏的半截版本没有意义，删掉，免得列表里出现假条目
                        let _ = fs::remove_file(&path);
                        format!("写章节版本失败 {}: {e}", path.display())
                    })?;
                return Ok((version, path));
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                clashes += 1;
                if clashes > 10_000 {
                    return Err(format!("分配章节版本号失败（{}）", dir.display()));
                }
                version += 1;
            }
            Err(e) => return Err(format!("创建章节版本失败 {}: {e}", path.display())),
        }
    }
}

/// `list_chapter_versions` 的实现：最新在前，分页。
pub fn list(
    data: &Path,
    book_id: &str,
    chapter_id: &str,
    page: i64,
    page_size: i64,
) -> Result<Value, String> {
    let dir = chapter_dir(data, book_id, chapter_id)?;
    let mut versions = existing(&dir);
    let total = versions.len();
    versions.reverse(); // 最新在前

    let page = if page < 1 { 1 } else { page };
    let page_size = if page_size < 1 {
        20
    } else {
        page_size.min(MAX_PAGE_SIZE)
    };
    let skip = (page - 1).saturating_mul(page_size).min(total as i64) as usize;

    let mut items: Vec<Value> = vec![];
    for v in versions.into_iter().skip(skip).take(page_size as usize) {
        // 单个坏文件不该让整段历史打不开
        let env = match read_envelope(&dir, v) {
            Ok(env) => env,
            Err(_) => continue,
        };
        let ch = &env["chapter"];
        items.push(json!({
            "version": env["version"].as_u64().unwrap_or(v),
            "savedAt": env["savedAt"].clone(),
            "words": ch["words"].as_i64().unwrap_or(0),
            "title": ch["title"].clone(),
        }));
    }
    Ok(json!({ "items": items, "total": total }))
}

/// `read_chapter_version` 的实现：返回完整章节对象（原样，不掺信封字段）。
pub fn read(data: &Path, book_id: &str, chapter_id: &str, version: u64) -> Result<Value, String> {
    let dir = chapter_dir(data, book_id, chapter_id)?;
    let env = read_envelope(&dir, version)?;
    match env.get("chapter") {
        Some(ch) if ch.is_object() => Ok(ch.clone()),
        _ => Err(format!("章节版本 {version} 内容缺失")),
    }
}

/// 这一章要落什么：新正文，加上「老库第一次改动」时要先补的原稿。
pub struct Target {
    pub id: String,
    pub chapter: Value,
    pub previous: Option<Value>,
}

/// 纯计算：从「盘上的书」和「要写的书」得出这次该给哪些章节留版本。不做任何 IO。
///
/// 脏章节 id（含分隔符等）直接跳过：书本身还要写成功，不能因为一个坏 id 整次保存失败。
pub fn plan(previous: Option<&Value>, next: &Value, explicit: Option<&str>) -> Vec<Target> {
    let explicit = explicit.map(str::trim).filter(|s| !s.is_empty());

    let mut prev_map: HashMap<String, Value> = HashMap::new();
    if let Some(prev) = previous {
        if let Some(list) = prev["chapters"].as_array() {
            for c in list {
                if let Some(id) = c["id"].as_str() {
                    prev_map.entry(id.to_string()).or_insert_with(|| c.clone());
                }
            }
        }
    }

    let mut out: Vec<Target> = vec![];
    for chapter in next["chapters"].as_array().cloned().unwrap_or_default() {
        let id = match chapter["id"].as_str() {
            Some(id) if safe_segment(id) => id.to_string(),
            _ => continue,
        };
        let prev = prev_map.get(&id).cloned();
        // serde_json 的 Map 按 key 排序，键序不影响相等判断
        let changed = match &prev {
            None => true,
            Some(p) => *p != chapter,
        };
        if !changed && explicit != Some(id.as_str()) {
            continue;
        }
        out.push(Target {
            id,
            chapter,
            previous: prev,
        });
    }
    out
}

/// 本次已经落下的版本文件。没 `keep` 就析构时删掉（写书失败的回滚）。
pub struct Pending {
    files: Vec<PathBuf>,
    kept: bool,
}

impl Pending {
    fn new() -> Self {
        Pending {
            files: vec![],
            kept: false,
        }
    }

    /// 书也存好了，这些版本作数。
    pub fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.kept {
            for f in &self.files {
                let _ = fs::remove_file(f);
            }
        }
    }
}

/// 把 `plan` 的结果真正写进 `book-versions/`。
///
/// 返回 `(落下的 (chapterId, version), Pending)`。调用方必须在书落盘成功之后才 `keep`；
/// 任何失败路径（包括 `?` 提前返回）交给 `Pending` 的析构做回滚。
pub fn commit(
    data: &Path,
    book_id: &str,
    targets: &[Target],
) -> Result<(Vec<(String, u64)>, Pending), String> {
    if !safe_segment(book_id) {
        return Err(format!("非法的书籍 id：{book_id}"));
    }
    let mut pending = Pending::new();
    let mut saved: Vec<(String, u64)> = vec![];

    for t in targets {
        let dir = chapter_dir(data, book_id, &t.id)?;

        // 老库第一次改动：先把盘上的原稿单独存一版，免得改完就再也找不回来。
        // 原稿先落，进程中途被杀也只会多出历史，不会丢原稿。
        // 原稿与正文一模一样时（点名保存但内容没动）不重复存两份。
        if existing(&dir).is_empty() {
            if let Some(p) = &t.previous {
                if *p != t.chapter {
                    let (_v, path) = save(&dir, p)?;
                    pending.files.push(path);
                }
            }
        }

        let (version, path) = save(&dir, &t.chapter)?;
        pending.files.push(path);
        saved.push((t.id.clone(), version));
    }
    Ok((saved, pending))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_root(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "miaowa-chapter-version-test-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).expect("建临时目录");
        p
    }

    fn chapter(id: &str, content: &str, words: i64) -> Value {
        json!({
            "id": id,
            "vol": "卷一",
            "title": format!("第 {id} 章"),
            "state": "draft",
            "content": content,
            "words": words,
        })
    }

    fn book(chapters: Vec<Value>) -> Value {
        json!({
            "id": "b1",
            "title": "长夜渡",
            "rev": 1,
            "chapters": chapters,
            "roles": [{ "id": "r1", "name": "沈砚" }],
            "lore": [],
        })
    }

    /// 正常路径：plan → commit → keep，等价于「书也存成功了」。
    fn record_ok(
        data: &Path,
        previous: Option<&Value>,
        next: &Value,
        explicit: Option<&str>,
    ) -> Vec<(String, u64)> {
        let targets = plan(previous, next, explicit);
        let (saved, pending) = commit(data, "b1", &targets).expect("落版本");
        pending.keep();
        saved
    }

    #[test]
    fn new_chapters_get_exactly_one_version() {
        let data = temp_root("new");
        let next = book(vec![chapter("c1", "<p>雨下了一夜</p>", 6)]);
        assert_eq!(
            record_ok(&data, None, &next, None),
            vec![("c1".to_string(), 1)]
        );

        let listed = list(&data, "b1", "c1", 1, 20).expect("列版本");
        assert_eq!(listed["total"], 1);
        assert_eq!(listed["items"][0]["version"], 1);
        assert_eq!(listed["items"][0]["words"], 6);
        assert_eq!(listed["items"][0]["title"], "第 c1 章");
        assert!(listed["items"][0]["savedAt"].is_string());

        let full = read(&data, "b1", "c1", 1).expect("读版本");
        assert_eq!(full["content"], "<p>雨下了一夜</p>");
        assert!(full.get("savedAt").is_none(), "读出来必须是干净的一整章");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn roles_and_lore_only_changes_save_nothing() {
        let data = temp_root("roles");
        let prev = book(vec![chapter("c1", "<p>雨</p>", 1)]);
        assert_eq!(record_ok(&data, None, &prev, None).len(), 1);

        let mut next = prev.clone();
        next["roles"] = json!([{ "id": "r1", "name": "沈砚" }, { "id": "r2", "name": "阿七" }]);
        next["lore"] = json!([{ "id": "l1", "name": "井底的水" }]);
        next["title"] = json!("长夜渡 · 修订");
        assert!(
            record_ok(&data, Some(&prev), &next, None).is_empty(),
            "只改角色/设定不该有章节版本"
        );
        assert_eq!(list(&data, "b1", "c1", 1, 20).unwrap()["total"], 1);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn first_change_of_an_old_book_keeps_the_original() {
        let data = temp_root("old");
        let prev = book(vec![chapter("c1", "<p>原稿</p>", 2)]);
        let next = book(vec![chapter("c1", "<p>改过的稿子</p>", 5)]);
        assert_eq!(
            record_ok(&data, Some(&prev), &next, None),
            vec![("c1".to_string(), 2)],
            "v1 原稿 + v2 新稿"
        );

        let listed = list(&data, "b1", "c1", 1, 20).unwrap();
        assert_eq!(listed["total"], 2);
        assert_eq!(listed["items"][0]["version"], 2, "最新在前");
        assert_eq!(read(&data, "b1", "c1", 1).unwrap()["content"], "<p>原稿</p>");
        assert_eq!(
            read(&data, "b1", "c1", 2).unwrap()["content"],
            "<p>改过的稿子</p>"
        );
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn explicit_chapter_saves_even_when_nothing_changed() {
        let data = temp_root("explicit");
        let prev = book(vec![chapter("c1", "<p>雨</p>", 1)]);
        record_ok(&data, None, &prev, None);

        // 内容没动，但编辑器点名保存这一章
        assert_eq!(
            record_ok(&data, Some(&prev), &prev, Some("c1")),
            vec![("c1".to_string(), 2)]
        );

        // 点一个不存在的章节：什么都不落，也不报错
        assert!(record_ok(&data, Some(&prev), &prev, Some("c-missing")).is_empty());
        // 空白 chapterId 等于没传
        assert!(record_ok(&data, Some(&prev), &prev, Some("  ")).is_empty());
        assert_eq!(list(&data, "b1", "c1", 1, 20).unwrap()["total"], 2);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn versions_are_unique_and_monotonic() {
        let data = temp_root("unique");
        let mut cur = book(vec![chapter("c1", "<p>0</p>", 1)]);
        record_ok(&data, None, &cur, None);
        for i in 1..6 {
            let prev = cur.clone();
            cur = book(vec![chapter("c1", &format!("<p>{i}</p>"), i)]);
            record_ok(&data, Some(&prev), &cur, None);
        }
        let mut nums = existing(&chapter_dir(&data, "b1", "c1").unwrap());
        nums.sort_unstable();
        assert_eq!(nums, vec![1, 2, 3, 4, 5, 6]);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn listing_pages_from_newest_and_is_bounded() {
        let data = temp_root("pages");
        let mut cur = book(vec![chapter("c1", "<p>0</p>", 0)]);
        record_ok(&data, None, &cur, None);
        for i in 1..=5 {
            let prev = cur.clone();
            cur = book(vec![chapter("c1", &format!("<p>{i}</p>"), i)]);
            record_ok(&data, Some(&prev), &cur, None);
        }

        let p1 = list(&data, "b1", "c1", 1, 2).unwrap();
        assert_eq!(p1["total"], 6);
        assert_eq!(p1["items"].as_array().unwrap().len(), 2);
        assert_eq!(p1["items"][0]["version"], 6);
        assert_eq!(p1["items"][1]["version"], 5);

        let p3 = list(&data, "b1", "c1", 3, 2).unwrap();
        assert_eq!(p3["items"][0]["version"], 2);
        assert_eq!(p3["items"][1]["version"], 1);

        // 越界页码只是空列表，不报错
        let far = list(&data, "b1", "c1", 99, 2).unwrap();
        assert_eq!(far["total"], 6);
        assert_eq!(far["items"].as_array().unwrap().len(), 0);

        // pageSize 上限与非法值
        assert_eq!(
            list(&data, "b1", "c1", 0, 0).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            6
        );
        assert_eq!(
            list(&data, "b1", "c1", 1, 100_000).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            6
        );
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn unsafe_ids_never_escape_the_versions_dir() {
        let data = temp_root("unsafe");
        let evil = json!([
            chapter("../escape", "<p>x</p>", 1),
            chapter("a/b", "<p>x</p>", 1),
            chapter("..", "<p>x</p>", 1),
            chapter("", "<p>x</p>", 1),
        ]);
        let next = book(vec![evil]);
        assert!(
            record_ok(&data, None, &next, None).is_empty(),
            "脏 id 跳过而不是报错"
        );
        assert!(!data.parent().unwrap().join("escape").exists());
        assert!(!data.join("b1").exists(), "一个目录都不该建出来");

        for bad in ["../escape", "a/b", "..", "", "a\\b"] {
            assert!(
                list(&data, "b1", bad, 1, 20).is_err(),
                "list 必须拒绝 {bad:?}"
            );
            assert!(
                read(&data, "b1", bad, 1).is_err(),
                "read 必须拒绝 {bad:?}"
            );
        }
        assert!(list(&data, "../x", "c1", 1, 20).is_err());

        // 脏 bookId 连提交都不许
        let targets = plan(None, &book(vec![chapter("c1", "<p>x</p>", 1)]), None);
        assert!(commit(&data, "../escape", &targets).is_err());
        assert!(!data.parent().unwrap().join("escape").exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn reading_a_missing_version_reports_an_error() {
        let data = temp_root("missing");
        let next = book(vec![chapter("c1", "<p>雨</p>", 1)]);
        record_ok(&data, None, &next, None);
        assert!(read(&data, "b1", "c1", 7).is_err());
        assert!(read(&data, "b1", "c9", 1).is_err());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn corrupt_version_files_do_not_break_the_list() {
        let data = temp_root("corrupt");
        let next = book(vec![chapter("c1", "<p>雨</p>", 1)]);
        record_ok(&data, None, &next, None);
        let dir = chapter_dir(&data, "b1", "c1").unwrap();
        fs::write(version_path(&dir, 2), "{ 半截").unwrap();

        let listed = list(&data, "b1", "c1", 1, 20).unwrap();
        assert_eq!(listed["total"], 2);
        assert_eq!(
            listed["items"].as_array().unwrap().len(),
            1,
            "坏文件被跳过"
        );
        assert_eq!(listed["items"][0]["version"], 1);
        assert!(read(&data, "b1", "c1", 2).is_err());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn version_numbers_only_come_from_numeric_files() {
        let data = temp_root("naming");
        let dir = chapter_dir(&data, "b1", "c1").unwrap();
        fs::create_dir_all(&dir).unwrap();
        for name in [
            "00000001.json",
            "00000003.json",
            "notes.json",
            "00000002.json.tmp",
        ] {
            fs::write(dir.join(name), "{}").unwrap();
        }
        assert_eq!(existing(&dir), vec![1, 3]);
        assert_eq!(save(&dir, &chapter("c1", "<p>x</p>", 1)).unwrap().0, 4);
        let _ = fs::remove_dir_all(&data);
    }

    /// 书没写成（没 keep）→ 本次落的版本必须被删掉，不留幽灵版本。
    #[test]
    fn dropping_pending_rolls_back_the_versions_it_wrote() {
        let data = temp_root("rollback");
        let prev = book(vec![chapter("c1", "<p>原稿</p>", 2)]);
        let next = book(vec![chapter("c1", "<p>新稿</p>", 2)]);
        let targets = plan(Some(&prev), &next, None);
        let (saved, pending) = commit(&data, "b1", &targets).unwrap();
        assert_eq!(saved, vec![("c1".to_string(), 2)]);
        assert_eq!(existing(&chapter_dir(&data, "b1", "c1").unwrap()).len(), 2);

        drop(pending); // 模拟书落盘失败
        assert!(
            existing(&chapter_dir(&data, "b1", "c1").unwrap()).is_empty(),
            "回滚后不该留下任何版本文件"
        );
        assert_eq!(list(&data, "b1", "c1", 1, 20).unwrap()["total"], 0);
        let _ = fs::remove_dir_all(&data);
    }

    /// 已经有历史时，回滚只删本次新建的那一版，更老的版本原样保留。
    #[test]
    fn rollback_keeps_older_versions_intact() {
        let data = temp_root("rollback-older");
        let v1 = book(vec![chapter("c1", "<p>一</p>", 1)]);
        record_ok(&data, None, &v1, None);

        let v2 = book(vec![chapter("c1", "<p>二</p>", 1)]);
        let targets = plan(Some(&v1), &v2, None);
        let (_saved, pending) = commit(&data, "b1", &targets).unwrap();
        assert_eq!(existing(&chapter_dir(&data, "b1", "c1").unwrap()), vec![1, 2]);

        drop(pending);
        assert_eq!(existing(&chapter_dir(&data, "b1", "c1").unwrap()), vec![1]);
        assert_eq!(read(&data, "b1", "c1", 1).unwrap()["content"], "<p>一</p>");
        let _ = fs::remove_dir_all(&data);
    }

    /// 老库首次「点名保存但正文没动」：只存一份，不把同一份正文写两次。
    #[test]
    fn explicit_save_of_unchanged_old_chapter_stores_one_copy() {
        let data = temp_root("explicit-old");
        let cur = book(vec![chapter("c1", "<p>原稿</p>", 2)]);
        assert_eq!(
            record_ok(&data, Some(&cur), &cur, Some("c1")),
            vec![("c1".to_string(), 1)],
            "原稿就是当前正文，一份就够"
        );
        assert_eq!(existing(&chapter_dir(&data, "b1", "c1").unwrap()), vec![1]);
        assert_eq!(read(&data, "b1", "c1", 1).unwrap()["content"], "<p>原稿</p>");
        let _ = fs::remove_dir_all(&data);
    }
}
