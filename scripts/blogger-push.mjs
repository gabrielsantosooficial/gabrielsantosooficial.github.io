import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const FEED_URL = "https://gabrielsantosooficial.blogspot.com/feeds/posts/default?alt=json&max-results=100";
const APP_ID = "c2f393f8-e2f1-492c-940c-c95fc34266d7";
const STATE_PATH = ".github/push-state.json";
const API_KEY = process.env.ONESIGNAL_REST_API_KEY;

function git(args) {
  execFileSync("git", args, { stdio: "inherit" });
}

function saveState(state, message) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
  git(["config", "user.name", "github-actions[bot]"]);
  git(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  git(["add", STATE_PATH]);
  try {
    execFileSync("git", ["diff", "--cached", "--quiet"], { stdio: "ignore" });
    console.log("Estado sem alterações.");
    return;
  } catch {
    // Há alterações preparadas para commit.
  }
  git(["commit", "-m", message]);
  git(["push"]);
}

function textFromHtml(html = "") {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function getEntryUrl(entry) {
  return entry.link?.find((item) => item.rel === "alternate")?.href ?? null;
}

function getEntryImage(entry) {
  const html = entry.content?.$t ?? entry.summary?.$t ?? "";
  const imageFromPost = html.match(/<img[^>]+(?:src|data-src)=["']([^"']+)["']/i)?.[1];
  const imageFromFeed = entry["media$thumbnail"]?.url ?? null;
  const image = imageFromPost ?? imageFromFeed;
  if (!image) return null;

  // O Blogger costuma entregar media$thumbnail em s72-c (baixa resolução).
  // Para URLs do próprio Blogger, solicita a versão de até 1600 px.
  return image.replace(/\/s\d+(?:-[a-z0-9-]+)?\//i, "/s1600/");
}

async function main() {
  const state = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  const feedUrl = `${FEED_URL}&_gso=${Date.now()}`;
  const response = await fetch(feedUrl, {
    cache: "no-store",
    headers: {
      "User-Agent": "GSO-Blogger-Push/1.1",
      "Cache-Control": "no-cache, no-store, max-age=0",
      "Pragma": "no-cache",
    },
  });
  if (!response.ok) throw new Error(`Blogger feed retornou HTTP ${response.status}`);
  const feed = await response.json();
  const entries = feed.feed?.entry ?? [];
  if (!entries.length) {
    console.log("Feed sem publicações. Nenhuma ação.");
    return;
  }

  const posts = entries.map((entry) => {
    const rawTitle = entry.title?.$t ?? "Nova publicação";
    const emphasizedTitle = rawTitle.match(/^\\s*\\*([^*]{2,100})\\*/)?.[1];
    const firstLine = rawTitle.split(/\\r?\\n/)[0];
    const shortTitle = textFromHtml(emphasizedTitle ?? firstLine).slice(0, 100) || "Nova publicação";
    return {
      id: entry.id?.$t,
      published: entry.published?.$t ?? entry.updated?.$t,
      title: shortTitle,
      url: getEntryUrl(entry),
      summary: textFromHtml(entry.summary?.$t ?? entry.content?.$t ?? ""),
      image: getEntryImage(entry),
    };
  }).filter((post) => post.id && post.published && post.url);

  posts.sort((a, b) => Date.parse(a.published) - Date.parse(b.published));
  const latestVisible = posts.at(-1);
  console.log(`Feed consultado sem cache: ${posts.length} publicação(ões). Mais recente: ${latestVisible.title} | ${latestVisible.published} | ${latestVisible.url}`);

  if (!state.initialized) {
    const latest = posts.at(-1);
    state.initialized = true;
    state.lastPostId = latest.id;
    state.lastPublished = latest.published;
    state.lastPostUrl = latest.url;
    state.seenPostIds = posts.map((post) => post.id);
    state.updatedAt = new Date().toISOString();
    saveState(state, "Inicializa cursor do Blogger sem enviar notificações");
    console.log("Primeira execução: cursor inicializado. Nenhuma notificação antiga foi enviada.");
    return;
  }

  const seen = new Set(state.seenPostIds ?? []);
  if (state.lastPostId) seen.add(state.lastPostId);
  const pending = posts.filter((post) => !seen.has(post.id));

  if (!pending.length) {
    console.log("Nenhuma nova publicação.");
    return;
  }

  if (!API_KEY) throw new Error("Segredo ONESIGNAL_REST_API_KEY ausente. Nenhuma notificação foi enviada.");

  for (const post of pending) {
    const description = post.summary
      ? post.summary.slice(0, 180)
      : "Uma nova publicação está disponível no Gabriel Santos Oficial.";

    const payload = {
      app_id: APP_ID,
      target_channel: "push",
      included_segments: ["Total Subscriptions"],
      headings: { en: post.title.slice(0, 100), pt: post.title.slice(0, 100) },
      contents: { en: description, pt: description },
      url: post.url,
      data: { blogger_post_id: post.id },
    };
    if (post.image) payload.chrome_web_image = post.image;

    const sent = await fetch("https://api.onesignal.com/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Key ${API_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const result = await sent.json().catch(() => ({}));
    if (!sent.ok || !result.id) {
      throw new Error(`OneSignal recusou a publicação "${post.title}": HTTP ${sent.status} — ${JSON.stringify(result)}`);
    }

    // Avança o cursor somente depois que o OneSignal confirmar a criação da mensagem.
    state.lastPostId = post.id;
    state.lastPublished = post.published;
    state.lastPostUrl = post.url;
    state.seenPostIds = [...(state.seenPostIds ?? []), post.id].slice(-500);
    state.updatedAt = new Date().toISOString();
    saveState(state, `Registra push enviado: ${post.id}`);
    console.log(`Push aceito pelo OneSignal: ${post.title} (message id: ${result.id})`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// Execução acionada para verificar publicações recentes do Blogger.
