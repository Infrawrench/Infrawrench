// An ICO is a directory followed by its images. Modern Windows accepts PNG
// entries, so render each resolution from the same SVG as the other platforms.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [, , source, output] = process.argv;
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2); // ICONDIR type
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
const images = sizes.map((size, i) => {
  const png = execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), source]);
  const entry = 6 + i * 16;
  directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
  return png;
});
writeFileSync(output, Buffer.concat([directory, ...images]));
