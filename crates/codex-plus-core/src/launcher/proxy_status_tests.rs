use super::*;
use crate::protocol_proxy::UpstreamWireApi;
use std::time::Duration;

#[derive(Default)]
struct CaptureSink(Vec<u8>);

impl SseSink for CaptureSink {
    async fn send(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.0.extend_from_slice(bytes);
        Ok(())
    }
}

async fn assert_completed_without_eof(wire: UpstreamWireApi, prefix: &[u8], chunks: &[&str]) {
    let _guard = crate::request_log::request_log_test_guard();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let chunks: Vec<String> = chunks.iter().map(|chunk| chunk.to_string()).collect();
    let (release, held) = tokio::sync::oneshot::channel();
    let upstream = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(socket.read_u8().await.unwrap());
        }
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")
            .await
            .unwrap();
        for chunk in chunks {
            tokio::time::sleep(Duration::from_millis(10)).await;
            socket
                .write_all(format!("{:X}\r\n{chunk}\r\n", chunk.len()).as_bytes())
                .await
                .unwrap();
        }
        // 不发 HTTP 终止块，模拟模型已结束但上游仍保持响应流。
        let _ = held.await;
    });
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("http://{address}/stream"))
        .send()
        .await
        .unwrap();
    let mut log = ProxyRequestLog::begin("POST", "/responses", None, None);
    let id = log.entry.id.clone();
    assert!(
        crate::request_log::running_requests()
            .iter()
            .any(|row| row.id == id)
    );
    let mut sink = CaptureSink::default();
    let mut final_usage = None;
    let result = tokio::time::timeout(Duration::from_secs(2), async {
        let result = forward_protocol_proxy_stream_for_client_with_live_request(
            &mut sink,
            prefix,
            response,
            wire,
            None,
            None,
            false,
            Some(&id),
            &mut final_usage,
            &mut log,
        )
        .await;
        let usage = log.entry.usage.clone();
        drop(log);
        result.map(|(failure, _, _)| (failure, usage))
    })
    .await;
    let _ = release.send(());
    upstream.await.unwrap();

    let (failure, usage) = result
        .expect("收到协议完成事件后必须结束，不能等待 HTTP EOF")
        .unwrap();
    assert_eq!(failure, None, "{wire:?}");
    assert!(
        !crate::request_log::running_requests()
            .iter()
            .any(|row| row.id == id)
    );
    let usage = usage.expect("完成前的用量必须保留");
    // Anthropic 单列缓存命中；代理的输入总量应把这 4 个 token 算进去。
    let input_tokens = if wire == UpstreamWireApi::AnthropicMessages {
        16
    } else {
        12
    };
    assert_eq!(usage.input_tokens, input_tokens);
    assert_eq!(usage.output_tokens, 3);
    assert_eq!(usage.cached_tokens, 4);
    let output = String::from_utf8(sink.0).unwrap();
    assert_eq!(
        output.matches("event: response.completed").count(),
        1,
        "{output}"
    );
    assert!(!output.contains("event: response.failed"), "{output}");
    // 没有 HTTP 结束证据时，receiver 只保留请求日志用量，不登记最终响应回执。
    assert!(final_usage.is_none(), "{wire:?}");
}

#[tokio::test]
async fn responses_completion_clears_live_request_without_http_eof() {
    let completed = concat!(
        "event: response.completed\n",
        "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",",
        "\"usage\":{\"input_tokens\":12,\"output_tokens\":3,",
        "\"input_tokens_details\":{\"cached_tokens\":4}}}}\n\n"
    );
    assert_completed_without_eof(
        UpstreamWireApi::Responses,
        &[],
        &[
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
            &completed[..40],
            &completed[40..],
        ],
    )
    .await;
    assert_completed_without_eof(UpstreamWireApi::Responses, completed.as_bytes(), &[]).await;
}

#[tokio::test]
async fn chat_done_clears_live_request_and_keeps_trailing_usage() {
    assert_completed_without_eof(
        UpstreamWireApi::ChatCompletions,
        &[],
        &[
            "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3,\"prompt_tokens_details\":{\"cached_tokens\":4}}}\n\n",
            "data: [DO",
            "NE]\n\n",
        ],
    )
    .await;
}

#[tokio::test]
async fn anthropic_message_stop_clears_live_request_without_http_eof() {
    assert_completed_without_eof(
        UpstreamWireApi::AnthropicMessages,
        &[],
        &[
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_live\",\"usage\":{\"input_tokens\":12,\"cache_read_input_tokens\":4,\"output_tokens\":3}}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}\n\n",
            "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_",
            "stop\"}\n\n",
        ],
    )
    .await;
    // message_delta 转成带用量的 finish_reason；这个终止信号到齐后同样不等 HTTP EOF。
    assert_completed_without_eof(
        UpstreamWireApi::AnthropicMessages,
        &[],
        &[
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_live\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"input_tokens\":12,\"cache_read_input_tokens\":4,\"output_tokens\":3}}\n\n",
        ],
    )
    .await;
}
