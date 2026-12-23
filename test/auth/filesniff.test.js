// Pure unit test for the upload content sniffer (no database).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const sniff = require("../../lib/fileSniff");

const sig = {
  pdf: Buffer.from("255044462d312e34", "hex"),
  png: Buffer.from("89504e470d0a1a0a", "hex"),
  jpg: Buffer.from("ffd8ffe000104a46", "hex"),
  zip: Buffer.from("504b0304140000000800", "hex"),   // docx/xlsx
  ole: Buffer.from("d0cf11e0a1b11ae1", "hex"),        // xls/doc
  evil: Buffer.from("MZ\x90\x00this is a .exe renamed .xlsx"),
  csv: Buffer.from("Empl_ID,Surname\nNN001,Smith\n"),
};

test("detectKind reads magic bytes, not names", () => {
  assert.equal(sniff.detectKind(sig.pdf), "pdf");
  assert.equal(sniff.detectKind(sig.png), "png");
  assert.equal(sniff.detectKind(sig.jpg), "jpg");
  assert.equal(sniff.detectKind(sig.zip), "zip");
  assert.equal(sniff.detectKind(sig.ole), "ole");
  assert.equal(sniff.detectKind(sig.evil), null);
});

async function write(name, buf) {
  const p = path.join(os.tmpdir(), "sniff-" + Math.random().toString(16).slice(2) + name);
  fs.writeFileSync(p, buf);
  return p;
}

test("an executable renamed .xlsx is rejected for a spreadsheet upload", async () => {
  const p = await write(".xlsx", sig.evil);
  assert.equal(await sniff.validateUpload(p, sniff.SHEET_KINDS), false);
  fs.unlinkSync(p);
});

test("a real xlsx (zip) and a csv pass a spreadsheet upload", async () => {
  const x = await write(".xlsx", sig.zip);
  const c = await write(".csv", sig.csv);
  assert.equal(await sniff.validateUpload(x, sniff.SHEET_KINDS), true);
  assert.equal(await sniff.validateUpload(c, sniff.SHEET_KINDS), true);
  fs.unlinkSync(x); fs.unlinkSync(c);
});

test("an executable renamed .pdf is rejected for a mail attachment", async () => {
  const p = await write(".pdf", sig.evil);
  assert.equal(await sniff.validateUpload(p, sniff.MAIL_KINDS), false);
  fs.unlinkSync(p);
});
