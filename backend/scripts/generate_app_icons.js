const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const svg = Buffer.from('<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg"><rect width="512" height="512" rx="96" fill="#152c3c"/><circle cx="256" cy="256" r="154" fill="#72e0b0"/><path d="M192 164h128M192 205h128M236 164c95 0 95 90 0 90h-30l93 95" fill="none" stroke="#152c3c" stroke-width="25" stroke-linecap="round"/></svg>');
const directory = path.resolve(__dirname, '../../new_react/public/icons');
fs.mkdirSync(directory, { recursive: true });
Promise.all([192, 512].map(size => sharp(svg).resize(size, size).png().toFile(path.join(directory, `icon-${size}.png`)))).catch(err => { console.error(err.message); process.exitCode = 1; });
