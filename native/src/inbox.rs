//! Multiplex only the inbox reads across one WSL boundary. In particular
//! there is no method flag, arbitrary GraphQL, or approval/merge endpoint.
use super::{read_cli, valid_mr};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    sync::{Mutex, OnceLock, mpsc},
};

fn positive(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit())
}

fn allowed_rest(path: &str) -> bool {
    if path == "user" {
        return true;
    }
    if let Some(filter) = path.strip_prefix("merge_requests?scope=all&state=opened&") {
        let Some((key, rest)) = filter.split_once('=') else {
            return false;
        };
        let Some((id, page)) = rest.split_once("&order_by=created_at&sort=asc&per_page=100&page=")
        else {
            return false;
        };
        return matches!(key, "assignee_id" | "author_id" | "reviewer_id")
            && positive(id)
            && positive(page);
    }
    if let Some((mr, page)) = path.split_once("/discussions?per_page=20&page=") {
        return valid_mr(mr) && positive(page);
    }
    valid_mr(path.strip_suffix("/approvals").unwrap_or(path))
}

fn allowed(args: &[String]) -> bool {
    if let [path] = args {
        return allowed_rest(path);
    }
    let [op, flag, query, variables @ ..] = args else {
        return false;
    };
    if op != "graphql" || flag != "-f" {
        return false;
    }
    let Some(query) = query.strip_prefix("query=") else {
        return false;
    };
    static TEMPLATES: OnceLock<Value> = OnceLock::new();
    let templates = TEMPLATES.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/inbox-queries.json"))
            .expect("valid inbox queries")
    });
    let remaining = if templates["mentioned"] == query {
        variables
    } else if templates["assigned"] == query || templates["created"] == query {
        let [flag, login, rest @ ..] = variables else {
            return false;
        };
        if flag != "-f" || !login.starts_with("login=") {
            return false;
        }
        rest
    } else {
        return false;
    };
    remaining.is_empty()
        || matches!(remaining,[flag,cursor] if flag=="-f" && cursor.starts_with("cursor="))
}

fn answer(id: u64, mut result: Value) -> io::Result<()> {
    result["id"] = json!(id);
    let mut out = io::BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut out, &result)?;
    out.write_all(b"\n")?;
    out.flush()
}

pub fn serve(glab: &std::path::Path) -> io::Result<()> {
    let (tx, rx) = mpsc::sync_channel::<(u64, Vec<String>)>(3);
    let jobs = Mutex::new(rx);
    std::thread::scope(|scope| {
        for _ in 0..3 {
            scope.spawn(|| {
                loop {
                    let job = jobs.lock().unwrap().recv();
                    let Ok((id, args)) = job else { break };
                    let result = read_cli(glab, &args).unwrap_or_else(|_| json!({"error":"read"}));
                    if answer(id, result).is_err() {
                        break;
                    }
                }
            });
        }
        answer(0, json!({"inbox":1}))?;
        for line in io::stdin().lock().lines() {
            let line = line?;
            if line.len() > 65536 {
                break;
            }
            let (id, args) = serde_json::from_str::<(u64, Vec<String>)>(&line)?;
            if id == 0 || !allowed(&args) {
                answer(id, json!({"error":"request"}))?;
                continue;
            }
            if tx.send((id, args)).is_err() {
                break;
            }
        }
        drop(tx);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_rest_reads_are_allowed() {
        let mr = "projects/team%2Fapp/merge_requests/12";
        for suffix in ["", "/approvals", "/discussions?per_page=20&page=2"] {
            assert!(allowed(&[format!("{mr}{suffix}")]));
        }
        for suffix in [
            "/approve",
            "/merge",
            "?sudo=root",
            "/discussions?per_page=20&page=1&x=2",
        ] {
            assert!(!allowed(&[format!("{mr}{suffix}")]));
        }
        assert!(allowed(&["user".to_string()]));
        assert!(!allowed(&[mr.into(), "--method".into(), "PUT".into()]));
        for (filter, ok) in [
            ("assignee_id=3", true),
            ("reviewer_id=5", true),
            ("author_id=42", true),
            ("sudo=12", false),
            ("author_id=2&x=3", false),
        ] {
            assert_eq!(
                allowed(&[format!(
                    "merge_requests?scope=all&state=opened&{filter}&order_by=created_at&sort=asc&per_page=100&page=3"
                )]),
                ok
            );
        }
    }
    #[test]
    fn queries_are_exact_and_only_variables_can_vary() {
        let templates: Value =
            serde_json::from_str(include_str!("../../src/inbox-queries.json")).unwrap();
        for key in ["mentioned", "created", "assigned"] {
            let mut args = vec![
                "graphql".to_owned(),
                "-f".into(),
                format!("query={}", templates[key].as_str().unwrap()),
            ];
            if key != "mentioned" {
                args.extend(["-f".into(), "login=dev".into()]);
            }
            assert!(allowed(&args));
            args.extend(["-f".into(), "cursor=next".into()]);
            assert!(allowed(&args));
            args[2] = "query=mutation { change }".into();
            assert!(!allowed(&args));
        }
    }
}
