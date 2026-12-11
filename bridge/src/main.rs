//! FigCraft's own MCP server (`figcraft_mcp::Server`, the same tools as `figcraft-cli mcp`), whose
//! backend forwards each control method to the app server, which runs it in the browser through
//! `window.figcraft.request(method, params)`.
//!
//! Wire to the app server: one TCP connection, one JSON object per line each way.
//! Out: `{"id", "method", "params"}`. In: `{"id", "ok": true, "result"}` or `{"id", "ok": false, "error"}`.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;

use figcraft_mcp::{Backend, Server};
use serde_json::{Value, json};

struct Browser {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
    next_id: u64,
}

impl Backend for Browser {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let line = json!({"id": self.next_id, "method": method, "params": params}).to_string() + "\n";
        self.writer.write_all(line.as_bytes()).map_err(|e| format!("app server: {e}"))?;
        let mut reply = String::new();
        if self.reader.read_line(&mut reply).map_err(|e| format!("app server: {e}"))? == 0 {
            return Err("app server closed the connection".into());
        }
        let reply: Value = serde_json::from_str(&reply).map_err(|e| format!("app server sent bad JSON: {e}"))?;
        if reply["ok"] == true {
            Ok(reply["result"].clone())
        } else {
            Err(reply["error"].as_str().unwrap_or("unknown error").to_string())
        }
    }

    fn has_ui(&self) -> bool {
        true
    }

    fn describe(&self) -> String {
        "FigCraft web, through figcraft-plus".into()
    }
}

fn main() -> std::io::Result<()> {
    let addr = std::env::var("FIGCRAFT_BRIDGE_ADDR").unwrap_or_else(|_| "127.0.0.1:8791".into());
    let writer = TcpStream::connect(&addr)?;
    let reader = BufReader::new(writer.try_clone()?);
    let mut server = Server::new(Box::new(Browser { reader, writer, next_id: 0 }));
    server.serve(std::io::stdin().lock(), std::io::stdout().lock())
}
