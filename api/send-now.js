const crypto = require("node:crypto");

function reply(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.status(status).json(body);
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return reply(res, 405, { ok: false, message: "Método não permitido." });
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host !== host) {
        return reply(res, 403, { ok: false, message: "Origem não autorizada." });
      }
    } catch {
      return reply(res, 403, { ok: false, message: "Origem inválida." });
    }
  }

  const adminToken = process.env.GSO_ADMIN_TOKEN;
  const githubToken = process.env.GITHUB_ACTIONS_TOKEN;
  if (!adminToken || !githubToken) {
    return reply(res, 503, {
      ok: false,
      message: "O painel ainda precisa ser configurado pelo administrador."
    });
  }

  const authorization = req.headers.authorization || "";
  const suppliedToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  if (!safeEqual(suppliedToken, adminToken)) {
    return reply(res, 401, { ok: false, message: "Código de acesso incorreto." });
  }

  try {
    const response = await fetch(
      "https://api.github.com/repos/gabrielsantosooficial/gabrielsantosooficial.github.io/actions/workflows/blogger-push.yml/dispatches",
      {
        method: "POST",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${githubToken}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "GSO-Noticias-Painel"
        },
        body: JSON.stringify({ ref: "main" })
      }
    );

    if (response.status !== 204) {
      const detail = await response.text();
      console.error("GitHub workflow dispatch falhou:", response.status, detail.slice(0, 500));
      return reply(res, 502, {
        ok: false,
        message: "Não foi possível iniciar o envio. Confira a configuração do acesso ao GitHub."
      });
    }

    return reply(res, 202, {
      ok: true,
      message: "Solicitação recebida. O sistema vai verificar o Blogger e enviar somente publicações ainda não notificadas."
    });
  } catch (error) {
    console.error("Falha ao acionar workflow:", error);
    return reply(res, 502, { ok: false, message: "Falha de conexão ao iniciar a verificação." });
  }
};
