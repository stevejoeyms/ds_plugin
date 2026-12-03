import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(dir, "../../docs");

const allowedHosts = [];
if (process.env.FIGMA_PUBLIC_URL) {
  try {
    allowedHosts.push(new URL(process.env.FIGMA_PUBLIC_URL).hostname);
  } catch {
    allowedHosts.push(process.env.FIGMA_PUBLIC_URL);
  }
}

export default {
  root: docsDir,
  server: {
    ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
  },
  plugins: [
    {
      name: "dsh-docs-root-rewrite",
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === "/" || req.url === "/index.html") {
            req.url = "/dsh-windows-flow.html";
          } else if (req.url?.startsWith("/?")) {
            req.url = "/dsh-windows-flow.html" + req.url.slice(1);
          }
          next();
        });
      },
    },
  ],
};
