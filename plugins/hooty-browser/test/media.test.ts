import assert from "node:assert/strict";
import { it } from "node:test";
import { FrameWindow } from "../host/frame-window.ts";

function frame(seq: number) {
	const value = Buffer.alloc(4);
	value.writeUInt32BE(seq);
	return value;
}
it("isolates a slow viewer, drops older pending frames and ignores a stale display ack", () => {
	const received: number[] = [];
	const fast: number[] = [];
	const slow = new FrameWindow((data) => {
		received.push(data.readUInt32BE());
		return true;
	});
	const quick = new FrameWindow((data) => {
		fast.push(data.readUInt32BE());
		return true;
	});
	for (let i = 1; i <= 100; i++) {
		slow.push(frame(i));
		quick.push(frame(i));
		quick.acknowledge(i);
	}
	slow.acknowledge(50);
	assert.deepEqual(received, [1]);
	assert.equal(fast.length, 100);
	slow.acknowledge(1);
	assert.deepEqual(received, [1, 100]);
	slow.push(frame(101));
	slow.reset();
	slow.push(frame(102));
	slow.acknowledge(100);
	slow.close();
	quick.close();
	slow.push(frame(103));
	assert.deepEqual(received, [1, 100, 102]);
});
it("retries the newest still after socket congestion and discards queued pixels on revoke", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let blocked = true;
	const received: number[] = [];
	const window = new FrameWindow((data) => {
		if (blocked) return false;
		received.push(data.readUInt32BE());
		return true;
	});
	window.push(frame(4));
	window.push(frame(5));
	blocked = false;
	t.mock.timers.tick(90);
	assert.deepEqual(received, [5]);
	window.push(frame(6));
	window.close();
	t.mock.timers.tick(4000);
	assert.deepEqual(received, [5]);
});

import { receiverAnswer, VideoSender } from "../host/rtc.ts";

it("only accepts receive-only answers without client ICE destinations or extra media", () => {
	const sdp =
		"v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nc=IN IP4 0.0.0.0\r\na=recvonly\r\n";
	assert.equal(receiverAnswer(sdp, false), sdp);
	assert.equal(receiverAnswer(sdp, true), undefined);
	for (const line of [
		"a=candidate:0 1 udp 1 127.0.0.1 5050 typ host",
		"a=remote-candidates:1 10.0.0.1 1111",
		"a=sendonly",
		"a=sendrecv",
		"m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
		"c=IN IP4 192.168.0.1",
		"a=rtcp:1234 IN IP4 127.0.0.1",
		"a=mid:0\na=candidate:0",
		"m=audio 9 UDP/TLS/RTP/SAVPF 96",
	])
		assert.equal(receiverAnswer(`${sdp}${line}\r\n`, false), undefined);
});

it("sends the source JPEG again when the viewer drew the same frame once more, never twice for one picture", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
	const sent: { type: string; key: string; id?: number }[] = [];
	const answer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
	const offer = "a=candidate:1 1 udp 1 example.local 5050 typ host";
	const sender = new VideoSender(
		async (op) => (op.kind === "offer" ? { sdp: offer, audio: false } : true),
		(message) => sent.push(message as (typeof sent)[number]),
		() => {},
	);
	t.after(() => sender.close());
	await sender.start(1, 1, false);
	const { key } = sent[0];
	await sender.answer(key, answer);
	sender.ready(key);
	t.mock.timers.tick(1000);
	sender.frame(frame(1));
	await new Promise(setImmediate);
	t.mock.timers.tick(1000);
	// The first still is late: the viewer has drawn the repeated frame as its picture 2 and drops it.
	for (const picture of [1, 1, 2]) sender.refine(key, picture);
	assert.deepEqual(
		sent.filter((m) => m.type === "detail").map((m) => m.id),
		[1, 2],
	);
});

import { readPdf } from "../host/page-actions.ts";

it("drops a PDF on revocation even if a chunk was already in flight", async () => {
	let valid = true;
	const reader = async () => {
		valid = false;
		return {
			data: Buffer.from("%PDF-1.7").toString("base64"),
			base64Encoded: true,
			eof: true,
		};
	};
	await assert.rejects(readPdf(reader, () => valid));
	await assert.rejects(
		readPdf(
			async () => ({
				data: Buffer.from("not a pdf").toString("base64"),
				base64Encoded: true,
				eof: true,
			}),
			() => true,
		),
	);
});
