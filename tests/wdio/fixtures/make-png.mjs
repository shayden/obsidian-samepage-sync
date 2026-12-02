// Writes a valid RGB PNG of random pixels: node make-png.mjs <out> <side>.
// Random data does not compress, so the file size is about 3 * side^2 bytes.
// The Dockerfile uses it to make the oversize fixture (> 4 MiB) at build time,
// so the binary never lands in git.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deflateSync } from 'node:zlib';

const [out, sideArg] = process.argv.slice(2);
const side = Number(sideArg);
if (!out || !Number.isInteger(side) || side < 1) {
	console.error('usage: node make-png.mjs <out> <side>');
	process.exit(2);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc32 = (buf) => {
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([len, body, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(side, 0);
ihdr.writeUInt32BE(side, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // RGB
const rows = [];
for (let y = 0; y < side; y++) rows.push(Buffer.from([0]), randomBytes(side * 3)); // filter 0 per row
const png = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	chunk('IHDR', ihdr),
	chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 1 })),
	chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`${out}: ${png.length} bytes`);
