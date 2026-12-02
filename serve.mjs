import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const port = Number(process.env.PORT) || 8765;

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".wav": "audio/wav",
};

function resolveRequest(urlPath) {
  let pathname = "/";
  try {
    pathname = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const stripped = pathname.replace(/^\/+/, "");
  const full = resolve(root, stripped);
  const rel = relative(root, full);
  if (rel.startsWith("..") || rel.includes(":")) return null;
  return full;
}

function lanUrls() {
  const urls = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) urls.push(`http://${entry.address}:${port}`);
    }
  }
  return urls;
}

const server = createServer((req, res) => {
  const target = resolveRequest(req.url || "/");
  if (!target) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }

  let filePath = target;
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = resolve(filePath, "index.html");
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("找不到頁面");
    return;
  }

  const type = types[extname(filePath).toLowerCase()] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  createReadStream(filePath).pipe(res);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`埠 ${port} 已被占用。請關掉另一個伺服器，或改用 PORT=8766 npm start`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen({ port, host: "::", ipv6Only: false }, () => {
  console.log("跳繩計次已啟動");
  console.log(`這台電腦：http://localhost:${port}`);
  console.log(`如果 localhost 開到別的網站，請改開 http://127.0.0.1:${port}`);
  const urls = lanUrls();
  if (urls.length) {
    console.log("同一 Wi-Fi 的其他裝置：");
    for (const url of urls) console.log(`  ${url}`);
    console.log("手機開鏡頭需要 HTTPS。區域網址如果被瀏覽器擋住，請先用這台電腦的 localhost 測試。");
  }
});
