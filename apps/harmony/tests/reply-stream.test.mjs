import assert from "node:assert/strict";
import test from "node:test";
import { ReplyStream } from "../entry/src/main/ets/model/ReplyStream.ts";

const event = (seq, eventType, payload) => ({
  taskId: "one",
  seq: String(seq),
  eventType,
  payload: { messageId: "reply", revision: String(seq), ...payload },
});
const start = event(1, "message.upsert", {
  role: "assistant",
  status: "streaming",
  blocks: [{ id: "answer", type: "markdown", text: "A" }],
});
const delta = event(2, "message.delta", {
  baseRevision: "1",
  blockId: "answer",
  text: "B",
});

test("block deltas append once, preserve previous snapshots, and yield to the final upsert", () => {
  const stream = new ReplyStream("one");
  assert.ok(stream.apply(start));
  assert.ok(stream.apply(delta));
  assert.ok(stream.apply(delta));
  assert.equal(start.payload.blocks[0].text, "A");
  assert.equal(stream.message.blocks[0].text, "AB");
  assert.ok(
    stream.apply(
      event(3, "message.upsert", {
        role: "assistant",
        status: "completed",
        text: "Complete",
      }),
    ),
  );
  assert.equal(stream.message.text, "Complete");
  assert.equal(stream.message.status, "completed");
});

test("wrong tasks, missing revisions and unknown blocks leave the cursor untouched", () => {
  const stream = new ReplyStream("one");
  stream.apply(start);
  for (const invalid of [
    { ...delta, taskId: "other" },
    { ...delta, seq: "3" },
    event(2, "message.delta", { baseRevision: "0", text: "X" }),
    event(2, "message.delta", {
      baseRevision: "1",
      blockId: "unknown",
      text: "X",
    }),
  ]) {
    assert.equal(stream.apply(invalid), false);
    assert.equal(stream.seq, 1);
  }
  assert.ok(
    stream.apply(
      event(2, "message.delta", { baseRevision: "1", text: "top-level" }),
    ),
  );
  assert.equal(stream.message.text, "top-level");
});
