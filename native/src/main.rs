//! Read-only GitLab transports. The Node worker owns request pacing, account
//! checks, revisions and the lifetime of each pipe.
mod inbox;
use serde_json::{Value, json};
use std::io::{self, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const MAX_RESPONSE: u64 = 24 * 1024 * 1024;
fn valid_mr(base: &str) -> bool {
    let Some((path, iid)) = base
        .strip_prefix("projects/")
        .and_then(|s| s.split_once("/merge_requests/"))
    else {
        return false;
    };
    path.contains("%2F")
        && path.split("%2F").all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        && !iid.is_empty()
        && !iid.starts_with('0')
        && iid.bytes().all(|b| b.is_ascii_digit())
}

fn read_cli(glab: &Path, args: &[String]) -> io::Result<Value> {
    let mut command = Command::new(glab);
    command
        .args(["api", "--hostname", "gitlab.com", "--include"])
        .args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    run_bounded(&mut command, Duration::from_secs(31))
}

// Drain both pipes concurrently without depending on GNU timeout. Limit the
// wait for EOF as well as process exit, including a child holding a pipe open.
fn run_bounded(command: &mut Command, timeout: Duration) -> io::Result<Value> {
    let deadline = Instant::now() + timeout;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if Instant::now() >= deadline {
        let _ = child.kill();
        let _ = child.wait();
        return Ok(json!({"error":"timeout"}));
    }
    let mut stderr = child.stderr.take().unwrap();
    let (err_tx, err_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = (&mut stderr).take(16384).read_to_end(&mut bytes);
        let _ = io::copy(&mut stderr, &mut io::sink());
        let _ = err_tx.send(bytes);
    });
    let mut out = child.stdout.take().unwrap().take(MAX_RESPONSE + 1);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = out.read_to_end(&mut bytes);
        let _ = tx.send(read.map(|_| bytes));
    });
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let read = rx.recv_timeout(remaining());
    let oversized = matches!(&read, Ok(Ok(bytes)) if bytes.len() as u64 > MAX_RESPONSE);
    if oversized || !matches!(read, Ok(Ok(_))) {
        let _ = child.kill();
        let _ = child.wait();
        return match read {
            Ok(Err(error)) => Err(error),
            _ if oversized => Ok(json!({"error":"size"})),
            _ => Ok(json!({"error":"timeout"})),
        };
    }
    let stdout = read.unwrap()?;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if remaining().is_zero() {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(json!({"error":"timeout"}));
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    let errors = err_rx.recv_timeout(remaining()).unwrap_or_default();
    response(&stdout, &errors, status.success())
}

// Preserve only the headers needed by the shared CLI quota controller.
// Raw API errors and repository contents never enter error messages.
fn response(stdout: &[u8], stderr: &[u8], success: bool) -> io::Result<Value> {
    let raw = std::str::from_utf8(stdout).map_err(|_| io::ErrorKind::InvalidData)?;
    let (head, body) = if raw.starts_with("HTTP/") {
        raw.split_once("\r\n\r\n")
            .or_else(|| raw.split_once("\n\n"))
            .ok_or(io::ErrorKind::InvalidData)?
    } else {
        ("", raw)
    };
    let status = head
        .split_ascii_whitespace()
        .nth(1)
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(0);
    let mut headers = format!("HTTP/1.1 {status}\r\n");
    for line in head.lines().skip(1) {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "retry-after"
                | "ratelimit-remaining"
                | "x-ratelimit-remaining"
                | "ratelimit-reset"
                | "x-ratelimit-reset"
        ) && value.len() < 128
        {
            headers.push_str(&format!("{key}: {}\r\n", value.trim()));
        }
    }
    let mut data = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
    let failed = !success || status >= 400 || !(data.is_array() || data.is_object());
    if failed {
        let message = data["message"].as_str().unwrap_or_default();
        let hint = format!("{} {message}", String::from_utf8_lossy(stderr)).to_ascii_lowercase();
        let hint = if ["rate limit", "rate_limit", "rate-limit", "429"]
            .iter()
            .any(|s| hint.contains(s))
        {
            "rate limit"
        } else if hint.contains("authentication") || hint.contains("log in") {
            "authentication"
        } else {
            ""
        };
        data = json!({"message":hint});
    }
    let mut result = json!({"headers":headers,"failed":failed});
    result["data"] = data;
    Ok(result)
}

fn valid_client(client: &Path) -> bool {
    let expected = if cfg!(windows) { "glab.exe" } else { "glab" };
    client.is_absolute()
        && client
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| {
                if cfg!(windows) {
                    s.eq_ignore_ascii_case(expected)
                } else {
                    s == expected
                }
            })
        && client.is_file()
}

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let base = args.next().unwrap_or_default();
    let client = args.next().unwrap_or_default();
    let glab = Path::new(&client);
    if base != "--inbox" || args.next().is_some() || !valid_client(glab) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    inbox::serve(glab)
}

#[cfg(test)]
mod tests;
