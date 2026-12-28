use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
};
use wmux_engine::{
    events::save_attachment,
    util::{id, which},
};
#[test]
fn codex_approval_images_use_turn_input() {
    let folder = std::env::temp_dir().join(format!("wmux-image-test-{}", id()));
    fs::create_dir_all(&folder).unwrap();
    let image = save_attachment("image.png", "iVBORw==").unwrap();
    let fixture = folder.join("provider.txt");
    fs::write(
        &fixture,
        r#"import json,os,sys
from pathlib import Path
root=Path(os.environ['WMUX_PROVIDER_ROOT'])
assert Path(os.environ['CODEX_HOME']) == root / '.codex'
assert Path(os.environ['CLAUDE_CONFIG_DIR']) == root / '.claude'
session=os.environ['WMUX_TEST_SESSION']
rollout=next((root / '.codex' / 'sessions').rglob('rollout-*.jsonl'))
assert json.loads(rollout.read_text())['payload']['id'] == session
assert sys.argv[1]=='app-server'
assert '--image' not in sys.argv
def read(): return json.loads(sys.stdin.readline())
def send(v): print(json.dumps(v),flush=True)
m=read(); assert m['method']=='initialize'
send({'id':m['id'],'result':{}})
assert read()['method']=='initialized'
m=read(); assert m['method']=='thread/resume' and m['params']['threadId']==session
send({'id':m['id'],'result':{'thread':{'id':'images'}}})
m=read(); assert m['method']=='turn/start'
turn=m['params']
assert len(turn['input'])==2
assert turn['input'][1]['type']=='localImage'
assert turn['input'][1]['path'].endswith('image.png')
send({'id':m['id'],'result':{'turn':{'id':'t1'}}})
send({'method':'turn/completed','params':{'threadId':'images','turn':{'status':'completed'}}})
"#,
    )
    .unwrap();
    let python = which("python").unwrap();
    #[cfg(windows)]
    fs::write(
        folder.join("codex.cmd"),
        format!(
            "@\"{}\" -u \"{}\" %*\r\n",
            python.display(),
            fixture.display()
        ),
    )
    .unwrap();
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = folder.join("codex");
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nexec '{}' -u '{}' \"$@\"\n",
                python.display(),
                fixture.display()
            ),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let paths = std::env::join_paths(std::iter::once(folder.clone()).chain(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    )))
    .unwrap();
    let session = uuid::Uuid::new_v4().to_string();
    let personal = folder.join("personal");
    let sessions = personal.join("sessions/2026/12/16");
    fs::create_dir_all(&sessions).unwrap();
    let history = json!({"type":"session_meta","payload":{"id":session,"cwd":folder}});
    let original = sessions.join(format!("rollout-2026-12-16T12-00-00-{session}.jsonl"));
    fs::write(&original, history.to_string()).unwrap();
    let isolated = folder.join(".vmux");
    let mut process = Command::new(env!("CARGO_BIN_EXE_wmux-engine"))
        .env("PATH", paths)
        .env("WMUX_PROVIDER_ROOT", &isolated)
        .env("CODEX_HOME", personal)
        .env("CLAUDE_CONFIG_DIR", folder.join("personal-claude"))
        .env("WMUX_TEST_SESSION", &session)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = process.stdin.take().unwrap();
    writeln!(input,"{}",json!({"op":"run","id":"image","model":"gpt-test","folder":folder.to_string_lossy(),"permission":"Ask for approval","resume":{"provider":"Codex", "id":session},"prompt":format!("Explain.\n\nAttached files:\n- {image}")})).unwrap();
    let mut done = false;
    for line in BufReader::new(process.stdout.take().unwrap()).lines() {
        let event: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if event["kind"] == "done" {
            assert_eq!(event["error"], "");
            done = true;
            break;
        }
    }
    assert!(done);
    assert_eq!(fs::read_to_string(original).unwrap(), history.to_string());
    drop(input);
    assert!(process.wait().unwrap().success());
    let _ = fs::remove_dir_all(folder);
    let _ = fs::remove_dir_all(PathBuf::from(image).parent().unwrap());
}
