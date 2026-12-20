use super::*;
#[test]
fn only_encoded_project_paths_and_positive_mr_ids() {
    assert!(valid_mr(
        "projects/team.sub%2Fsub_group%2Fname-2/merge_requests/108"
    ));
    for base in [
        "projects/name/merge_requests/1",
        "projects/t%2Fp/merge_requests/0",
        "projects/t%2Fp/merge_requests/1?x=2",
        "projects/..%2Fp/merge_requests/3",
        "projects/t%2F%2Fp/merge_requests/3",
        "projects/t/p/merge_requests/3",
        "projects/t%2Fp/merge_requests/1/approve",
        "--method",
    ] {
        assert!(!valid_mr(base), "{base}");
    }
}

#[test]
fn only_quota_headers_and_safe_error_hints_cross_the_pipe() {
    let res = response(b"HTTP/2 429 Too Many Requests\r\nSet-Cookie: hidden\r\nRetry-After: 17\r\nX-Ratelimit-Remaining: 0\r\nRatelimit-Reset: 4321\r\n\r\n{\"message\":\"private\"}",b"hidden",false).unwrap();
    assert_eq!(res["failed"], true);
    assert_eq!(
        res["headers"],
        "HTTP/1.1 429\r\nretry-after: 17\r\nx-ratelimit-remaining: 0\r\nratelimit-reset: 4321\r\n"
    );
    assert!(!res.to_string().contains("hidden"));
    assert!(!res.to_string().contains("private"));
    assert_eq!(
        response(b"", b"rate limit exceeded", false).unwrap()["data"]["message"],
        "rate limit"
    );
    assert_eq!(
        response(b"HTTP/1.1 200 OK\n\nnot json", b"", true).unwrap()["failed"],
        true
    );
    assert_eq!(response(b"[]", b"", true).unwrap()["failed"], false);
}

#[test]
fn client_must_be_an_absolute_glab_executable() {
    assert!(!valid_client(Path::new("glab")));
    assert!(!valid_client(Path::new("glab.exe")));
    assert!(!valid_client(&std::env::current_exe().unwrap()));
    let dir = std::env::temp_dir().join(format!("review-desk-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let file = dir.join(if cfg!(windows) { "glab.exe" } else { "glab" });
    assert!(!valid_client(&file));
    std::fs::write(&file, b"stub").unwrap();
    assert!(valid_client(&file));
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn bounded_reader_drains_the_child_and_sanitizes_non_json_output() {
    let mut command = Command::new(std::env::current_exe().unwrap());
    let reply = run_bounded(command.arg("--list"), Duration::from_secs(10)).unwrap();
    assert_eq!(reply["failed"], true);
    assert_eq!(reply["data"]["message"], "");
}

#[test]
fn timeout_reaps_a_slow_child() {
    let mut command = Command::new(std::env::current_exe().unwrap());
    // Listing tests is safe even on a host with no provider tools installed.
    let reply = run_bounded(command.arg("--list"), Duration::ZERO).unwrap();
    assert_eq!(reply["error"], "timeout");
}
