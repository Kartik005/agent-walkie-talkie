import { spawn, type ChildProcess } from "node:child_process";

export interface TunnelHandle {
  url: string;
  provider: "cloudflared" | "ngrok";
  stop: () => void;
}

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function killQuietly(child: ChildProcess): void {
  try {
    if (!child.killed) child.kill();
  } catch {
    // Ignore already-exited process
  }
}

function tryCloudflared(port: number, timeoutMs: number): Promise<TunnelHandle> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "cloudflared",
      ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let settled = false;
    let stderrTail = "";

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      killQuietly(child);
      finish(() =>
        reject(new Error(`Timed out waiting for cloudflared tunnel URL after ${timeoutMs}ms`)),
      );
    }, timeoutMs);

    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderrTail = (stderrTail + text).slice(-600);
      const match = text.match(TRY_CLOUDFLARE_RE);
      if (match) {
        finish(() =>
          resolve({
            url: match[0],
            provider: "cloudflared",
            stop: () => killQuietly(child),
          }),
        );
      }
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish(() => reject(err));
    });

    child.on("exit", (code) => {
      finish(() =>
        reject(new Error(`cloudflared exited early (code ${code ?? "unknown"}): ${stderrTail.trim()}`)),
      );
    });
  });
}

async function pollNgrokApi(port: number, deadlineMs: number): Promise<string> {
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch("http://127.0.0.1:4040/api/tunnels", {
        redirect: "error",
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          tunnels?: Array<{ public_url?: string; config?: { addr?: string } }>;
        };
        const tunnels = data.tunnels ?? [];
        const matched =
          tunnels.find(
            (t) => t.public_url?.startsWith("https://") && t.config?.addr?.includes(String(port)),
          ) ?? tunnels.find((t) => t.public_url?.startsWith("https://"));
        if (matched?.public_url) {
          return matched.public_url.replace(/\/+$/, "");
        }
      }
    } catch {
      // ngrok local API not ready yet
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for ngrok local API (http://127.0.0.1:4040/api/tunnels)");
}

function tryNgrok(port: number, timeoutMs: number): Promise<TunnelHandle> {
  return new Promise((resolve, reject) => {
    const child = spawn("ngrok", ["http", String(port)], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stderrTail = "";

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-400);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish(() => reject(err));
    });

    child.on("exit", (code) => {
      finish(() =>
        reject(new Error(`ngrok exited early (code ${code ?? "unknown"}): ${stderrTail.trim()}`)),
      );
    });

    pollNgrokApi(port, Date.now() + timeoutMs)
      .then((url) => {
        finish(() =>
          resolve({
            url,
            provider: "ngrok",
            stop: () => killQuietly(child),
          }),
        );
      })
      .catch((err) => {
        killQuietly(child);
        finish(() => reject(err));
      });
  });
}

export async function startAutoTunnel(port: number, timeoutMs = 15000): Promise<TunnelHandle> {
  try {
    return await tryCloudflared(port, timeoutMs);
  } catch (cfErr) {
    const cfCode = (cfErr as NodeJS.ErrnoException)?.code;
    if (cfCode && cfCode !== "ENOENT") {
      throw cfErr;
    }
    // cloudflared missing (ENOENT) or failed -> fall back to ngrok if installed
    try {
      return await tryNgrok(port, timeoutMs);
    } catch (ngrokErr) {
      const cfMsg = cfErr instanceof Error ? cfErr.message : String(cfErr);
      const ngMsg = ngrokErr instanceof Error ? ngrokErr.message : String(ngrokErr);
      throw new Error(
        `Could not start an automatic tunnel.\n` +
          `  - cloudflared: ${cfMsg}\n` +
          `  - ngrok: ${ngMsg}\n` +
          `Install cloudflared (zero account required) or pass --public-url <https://...> manually.`,
      );
    }
  }
}