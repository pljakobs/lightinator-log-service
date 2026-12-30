const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CrashDecoder } = require("../src/crashDecoder");

const ip = "192.0.2.7";
const prefix = "Application::reportCrashDump: ";
const trigger = "pc=0x4024afed sp=0x3ffffcf0 excvaddr=0x00000000";
const row = "3ffffcf0: 40001f46 00000007 3ffffd00 400005e1";
const nextRow = "3ffffd00: 4000df64 00000030 00000004 0000002c";

function collector() {
  const decoder = Object.create(CrashDecoder.prototype);
  decoder._collecting = new Map();
  decoder.warnings = [];
  decoder._log = (sourceIp, id, message, level) => {
    if (level === "warn") decoder.warnings.push({ sourceIp, id, message });
  };
  return decoder;
}

test("a burst of stack rows without a trigger warns once per device and boot", () => {
  const decoder = collector();
  const feed = (id, message, bootNonce = 42, sourceIp = ip) => decoder.feed({ id, message, sourceIp, bootNonce });
  assert.equal(feed(1, prefix + row), false);
  assert.equal(feed(2, prefix + nextRow), false);
  assert.equal(feed(3, "Backtrace: 0x400d5ca2:0x3ffbcdc0", 43), false);
  assert.equal(feed(4, "#0 pc=0x400811b6", 42, "192.0.2.8"), false);

  assert.equal(decoder._collecting.size, 0);
  assert.deepEqual(decoder.warnings.map(w => [w.sourceIp, w.id]), [[ip, 1], [ip, 3], ["192.0.2.8", 4]]);
  assert.match(decoder.warnings[0].message, /without a crash trigger.*skipping decode/i);
  assert.ok(!decoder.warnings[0].message.includes(row));
});

test("a reporter prefix or an address in an ordinary message is not a stack row", () => {
  const decoder = collector();
  for (const message of [prefix + "ready", "range 0x400d5ca2:0x3ffbcdc0", "deadbeef: 12345678 packets"]) {
    assert.equal(decoder.feed({ sourceIp: ip, message }), false);
  }
  assert.deepEqual(decoder.warnings, []);
});

test("a stack row starts the stack section even when the header was lost", async () => {
  const decoder = collector();
  const decoded = [];
  decoder._decode = async (_ip, id, _record, lines) => { decoded.push({ id, lines }); };
  for (const [id, message] of [trigger, row, trigger, nextRow, "Starting Wi-Fi"].entries()) {
    decoder.feed({ id, sourceIp: ip, message });
  }
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(decoded, [{ id: 0, lines: [trigger, row] }, { id: 2, lines: [trigger, nextRow] }]);
  assert.deepEqual(decoder.warnings, []);
});

test("a row from a new boot cannot extend the previous crash", async () => {
  const decoder = collector();
  const decoded = [];
  decoder._decode = async (_ip, _id, _record, lines) => { decoded.push(lines); };
  decoder.feed({ id: 1, sourceIp: ip, bootNonce: 11, message: trigger });
  const accepted = decoder.feed({ id: 2, sourceIp: ip, bootNonce: 12, message: row });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(accepted, false);
  assert.deepEqual(decoded, [[trigger]]);
  assert.equal(decoder.warnings[0].id, 2);
});

test("rerunning a partial dump recovers adjacent rows without a header and stops at a different boot nonce", () => {
  const decoder = collector();
  const rows = [
    { id: 11, bootNonce: 55, message: prefix + trigger },
    { id: 12, bootNonce: 55, message: prefix + row },
    { id: 13, bootNonce: 55, message: prefix + nextRow },
    { id: 14, bootNonce: 56, message: prefix + row },
  ];
  decoder.db = { prepare: () => ({ all: () => rows }) };
  const partial = [trigger, row].join("\n");

  assert.equal(decoder._recoverStoredStackRows(11, ip, 5, partial), [trigger, row, nextRow].join("\n"));
  rows.shift();
  assert.equal(decoder._recoverStoredStackRows(11, ip, 5, partial), partial);
});
