//! 零依赖字节流增量 Server-Sent Events（SSE）状态机解码器。
//!
//! - 在字节层面按 `\n` 切行，确保 UTF-8 多字节字符被任意 TCP 分片截断时不产生乱码；
//! - 支持 `\r\n` 与 `\n` 混排、`:` 注释心跳跳过、`event:` 跟踪、多行 `data:` 以 `\n` 拼接；
//! - 空行触发出帧，EOF 时经 [`SseDecoder::finish`] 安全 flush 残余缓冲。

/// 解码后的一帧 SSE 事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

/// 增量 SSE 解码器。
#[derive(Debug, Default)]
pub struct SseDecoder {
    byte_buf: Vec<u8>,
    current_event: Option<String>,
    data_lines: Vec<String>,
}

impl SseDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// 推入任意字节分片，返回本轮解码出的全部完整事件帧。
    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.byte_buf.extend_from_slice(chunk);
        let mut events = Vec::new();

        while let Some(newline_pos) = self.byte_buf.iter().position(|&b| b == b'\n') {
            let mut line_bytes: Vec<u8> = self.byte_buf.drain(..=newline_pos).collect();
            // 剥离末尾 `\n` 与可选 `\r`。
            line_bytes.pop();
            if line_bytes.last() == Some(&b'\r') {
                line_bytes.pop();
            }
            let line = String::from_utf8_lossy(&line_bytes);
            if let Some(ev) = self.process_line(&line) {
                events.push(ev);
            }
        }

        events
    }

    /// 流 EOF 时 flush 残余未以换行/空行收尾的数据。
    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut events = Vec::new();

        if !self.byte_buf.is_empty() {
            let mut line_bytes = std::mem::take(&mut self.byte_buf);
            if line_bytes.last() == Some(&b'\r') {
                line_bytes.pop();
            }
            let line = String::from_utf8_lossy(&line_bytes);
            if let Some(ev) = self.process_line(&line) {
                events.push(ev);
            }
        }

        if let Some(ev) = self.flush_event() {
            events.push(ev);
        }

        events
    }

    fn process_line(&mut self, line: &str) -> Option<SseEvent> {
        if line.is_empty() {
            return self.flush_event();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, raw_value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => {
                self.current_event = Some(raw_value.to_string());
            }
            "data" => {
                self.data_lines.push(raw_value.to_string());
            }
            // id / retry 与未知字段在 LLM 流式场景下忽略。
            _ => {}
        }
        None
    }

    fn flush_event(&mut self) -> Option<SseEvent> {
        if self.data_lines.is_empty() {
            self.current_event = None;
            return None;
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        let event = self.current_event.take();
        Some(SseEvent { event, data })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_single_byte_split_utf8_and_crlf() {
        let payload =
            "event: delta\r\n: keep-alive\r\ndata: {\"text\":\"你好喵\"}\r\n\r\ndata: [DONE]\n\n";
        let mut decoder = SseDecoder::new();
        let mut events = Vec::new();
        for b in payload.as_bytes() {
            events.extend(decoder.push(&[*b]));
        }
        events.extend(decoder.finish());

        assert_eq!(
            events,
            vec![
                SseEvent {
                    event: Some("delta".to_string()),
                    data: r#"{"text":"你好喵"}"#.to_string(),
                },
                SseEvent {
                    event: None,
                    data: "[DONE]".to_string(),
                },
            ]
        );
    }

    #[test]
    fn joins_multiline_data_and_flushes_eof_without_trailing_blank_line() {
        let mut decoder = SseDecoder::new();
        let mut events = decoder.push(b"data: line1\ndata:line2\n\nevent: done\ndata: tail");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "line1\nline2");

        events.extend(decoder.finish());
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].event.as_deref(), Some("done"));
        assert_eq!(events[1].data, "tail");
    }

    #[test]
    fn ignores_comments_and_empty_event_only_blocks() {
        let mut decoder = SseDecoder::new();
        let mut events = decoder.push(b": ping\n\nevent: orphan\n\ndata: ok\n\n");
        events.extend(decoder.finish());
        assert_eq!(
            events,
            vec![SseEvent {
                event: None,
                data: "ok".to_string(),
            }]
        );
    }
}
