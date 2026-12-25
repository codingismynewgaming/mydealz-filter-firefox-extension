#!/usr/bin/env node

// Packages the shared app-files sources with safari/manifest.json.
// Dependency-free, so it runs on macOS, Windows and Linux.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appFilesDir = path.join(rootDir, "app-files");
const buildsDir = path.join(rootDir, "builds");
const unpackedDir = path.join(buildsDir, "safari-unpacked");
const SHARED_DIRS = ["src", "_locales", "icons"];

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, "utf8"));

function crc32(data) {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// Minimal ZIP writer: POSIX paths and fixed timestamps, so builds are reproducible.
function createZip(entries) {
  const DOS_DATE = 0x21; // 1980-01-01
  const UTF8_NAMES = 0x0800;
  const DEFLATE = 8;
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const compressed = zlib.deflateRawSync(data, { level: 9 });

    // Fields shared by the local and the central header
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(DEFLATE, 4);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(compressed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);

    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, nameBytes, compressed]);

    const centralTail = Buffer.alloc(14);
    centralTail.writeUInt32LE(offset, 10);
    centralParts.push(
      Buffer.from("PK\x01\x02\x14\x00", "latin1"),
      common,
      centralTail,
      nameBytes
    );

    localParts.push(local);
    offset += local.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

function listFiles(dir, prefix = "") {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`]
    )
    .sort();
}

function build() {
  const manifest = readJson(path.join(rootDir, "safari/manifest.json"));
  const { version } = readJson(path.join(appFilesDir, "manifest.json"));
  if (manifest.version !== version) {
    throw new Error(`safari/manifest.json has version ${manifest.version}, expected ${version}`);
  }

  fs.rmSync(unpackedDir, { recursive: true, force: true });
  fs.mkdirSync(unpackedDir, { recursive: true });
  for (const dir of SHARED_DIRS) {
    fs.cpSync(path.join(appFilesDir, dir), path.join(unpackedDir, dir), {
      recursive: true,
      filter: (source) => path.basename(source) !== ".DS_Store",
    });
  }
  fs.copyFileSync(
    path.join(rootDir, "safari/manifest.json"),
    path.join(unpackedDir, "manifest.json")
  );

  const referencedFiles = [
    ...manifest.background.scripts,
    ...manifest.content_scripts.flatMap((script) => script.js),
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_ui.page,
  ];
  for (const file of referencedFiles) {
    if (!fs.existsSync(path.join(unpackedDir, file))) {
      throw new Error(`Missing file referenced in safari/manifest.json: ${file}`);
    }
  }

  const files = listFiles(unpackedDir);
  const zipPath = path.join(buildsDir, `mydealz-de-filter-safari-v${version}.zip`);
  fs.writeFileSync(
    zipPath,
    createZip(files.map((name) => ({ name, data: fs.readFileSync(path.join(unpackedDir, name)) })))
  );
  console.log(`[build-safari] ${zipPath} (${files.length} files)`);
}

build();
