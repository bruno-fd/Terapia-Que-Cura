import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import sanitizeHtml from "sanitize-html";

const PORT = Number(process.env.PORT);
if (!Number.isFinite(PORT) || PORT <= 0) {
  throw new Error("PORT must be a positive number.");
}

const PUBLIC_ORIGIN = "https://terapiaquecura.com.br";
const PUBLIC_DIR = new URL("./dist/public/", import.meta.url);
const INDEX_PATH = new URL("index.html", PUBLIC_DIR);
const CACHE_TTL_MS = 60_000;
const API_TIMEOUT_MS = 8_000;

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

const PUBLIC_PAGES = {
  "/": {
    title: "Encontre um psicólogo | Terapia Que Cura",
    description:
      "Encontre psicólogos para cuidar da sua saúde mental com acolhimento, segurança e atendimento online.",
    h1: "Sua saúde mental importa.",
    content:
      "Tem horas que a vida pesa demais. A Terapia Que Cura ajuda você a encontrar psicólogos preparados para oferecer apoio.",
    links: [
      ["/psicologos", "Encontrar um psicólogo"],
      ["/blog", "Conteúdos sobre saúde mental"],
      ["/quem-somos", "Conheça a Terapia Que Cura"],
    ],
  },
  "/psicologos": {
    title: "Encontrar psicólogo | Terapia Que Cura",
    description:
      "Encontre um psicólogo para atendimento online de acordo com o que você precisa e dê o primeiro passo para cuidar da saúde mental.",
    h1: "Encontrar psicólogo",
    content:
      "Busque profissionais de psicologia e encontre atendimento para suas necessidades de saúde mental.",
    links: [["/blog", "Leia conteúdos sobre saúde mental"]],
  },
  "/quem-somos": {
    title: "Quem somos | Terapia Que Cura",
    description:
      "Conheça a Terapia Que Cura, uma plataforma criada para aproximar pessoas de psicólogos e tornar o cuidado com a saúde mental mais acessível.",
    h1: "Quem somos",
    content:
      "A Terapia Que Cura existe para facilitar o encontro entre quem busca apoio psicológico e profissionais preparados para ajudar.",
    links: [["/psicologos", "Encontrar um psicólogo"]],
  },
  "/termos-de-uso": {
    title: "Termos de uso | Terapia Que Cura",
    description:
      "Consulte os termos de uso da plataforma Terapia Que Cura e entenda as regras aplicáveis aos seus serviços.",
    h1: "Termos de uso",
    content:
      "Leia as condições, responsabilidades e regras para utilização da plataforma Terapia Que Cura.",
    links: [["/politica-de-privacidade", "Política de privacidade"]],
  },
  "/politica-de-privacidade": {
    title: "Política de privacidade | Terapia Que Cura",
    description:
      "Saiba como a Terapia Que Cura coleta, utiliza e protege dados pessoais em sua política de privacidade.",
    h1: "Política de privacidade",
    content:
      "Conheça as práticas de privacidade e proteção de dados pessoais adotadas pela Terapia Que Cura.",
    links: [["/termos-de-uso", "Termos de uso"]],
  },
};

const PRIVATE_PREFIXES = [
  "/admin",
  "/cadastro",
  "/login",
  "/painel",
  "/sign-in",
  "/sign-up",
];

const BLOG_CATEGORIES = new Map([
  ["ansiedade-e-estresse", "Ansiedade e Estresse"],
  ["depressao-e-transtornos-de-humor", "Depressão e Transtornos de Humor"],
  ["relacionamentos-e-casais", "Relacionamentos e Casais"],
  ["familia-e-parentalidade", "Família e Parentalidade"],
  ["infancia-e-adolescencia", "Infância e Adolescência"],
  ["luto-envelhecimento-e-cuidados-paliativos", "Luto, Envelhecimento e Cuidados Paliativos"],
  ["autoconhecimento-e-desenvolvimento-pessoal", "Autoconhecimento e Desenvolvimento Pessoal"],
  ["traumas-e-violencia", "Traumas e Violência"],
  ["dependencias-e-compulsoes", "Dependências e Compulsões"],
  ["transtornos-alimentares", "Transtornos Alimentares"],
  ["sexualidade-e-identidade-de-genero", "Sexualidade e Identidade de Gênero"],
  ["saude-mental-e-transtornos-psiquiatricos", "Saúde Mental e Transtornos Psiquiátricos"],
  ["avaliacoes-e-pericias-psicologicas", "Avaliações e Perícias Psicológicas"],
  ["carreira-e-vida-profissional", "Carreira e Vida Profissional"],
]);

let indexTemplate;
let postsCache = { expiresAt: 0, value: null, pending: null };

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJson(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function apiOrigin() {
  if (process.env.SEO_API_ORIGIN) {
    const configured = new URL(process.env.SEO_API_ORIGIN);
    if (!["http:", "https:"].includes(configured.protocol)) {
      throw new Error("SEO_API_ORIGIN must use http or https.");
    }
    return configured.origin;
  }
  const domain = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim();
  if (!domain) {
    throw new Error("REPLIT_DOMAINS or SEO_API_ORIGIN is required.");
  }
  return `https://${domain}`;
}

function validPost(post) {
  return (
    post &&
    typeof post === "object" &&
    typeof post.slug === "string" &&
    typeof post.title === "string" &&
    typeof post.excerpt === "string" &&
    typeof post.category === "string" &&
    Array.isArray(post.body) &&
    typeof post.bodyHtml === "string" &&
    post.published === true
  );
}

async function fetchPublishedPosts() {
  if (postsCache.value && postsCache.expiresAt > Date.now()) {
    return postsCache.value;
  }
  if (postsCache.pending) return postsCache.pending;

  postsCache.pending = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetch(`${apiOrigin()}/api/blog/posts`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Blog API returned HTTP ${response.status}.`);
      }
      const payload = await response.json();
      if (!Array.isArray(payload) || !payload.every(validPost)) {
        throw new Error("Blog API returned an invalid response.");
      }
      postsCache = {
        expiresAt: Date.now() + CACHE_TTL_MS,
        value: payload,
        pending: null,
      };
      return payload;
    } finally {
      clearTimeout(timer);
      postsCache.pending = null;
    }
  })();

  return postsCache.pending;
}

function headMarkup({
  title,
  description,
  canonical,
  image = `${PUBLIC_ORIGIN}/opengraph.webp`,
  type = "website",
  robots = "index, follow",
  jsonLd = [],
  blogJsonLd = false,
}) {
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="robots" content="${escapeHtml(robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:type" content="${escapeHtml(type)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    ...(jsonLd.length
      ? [
          `<script type="application/ld+json"${blogJsonLd ? ' data-blog-jsonld=""' : ""}>${safeJson(jsonLd)}</script>`,
        ]
      : []),
  ];
  return tags.join("\n    ");
}

function applyHead(html, head) {
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(
      /\s*<meta\s+(?:name|property)=["'](?:description|robots|og:[^"']+|twitter:[^"']+)["'][^>]*>/gi,
      "",
    )
    .replace(/\s*<link\s+rel=["']canonical["'][^>]*>/gi, "")
    .replace("</head>", `    ${head}\n  </head>`);
}

function pageDocument(head, snapshot) {
  return applyHead(indexTemplate, head).replace(
    "<!--SEO_CONTENT-->",
    `<div data-seo-snapshot>${snapshot}</div>`,
  );
}

function layout(content) {
  return `<main class="min-h-screen bg-[#F5F4F2]"><div class="container mx-auto max-w-[1000px] px-6 py-12">${content}</div></main>`;
}

function publicPageSnapshot(page) {
  const links = page.links
    .map(
      ([href, label]) =>
        `<li><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></li>`,
    )
    .join("");
  return layout(
    `<article><h1>${escapeHtml(page.h1)}</h1><p>${escapeHtml(page.content)}</p><nav aria-label="Links relacionados"><ul>${links}</ul></nav></article>`,
  );
}

function postBody(post) {
  if (post.bodyHtml.trim()) {
    return sanitizeHtml(post.bodyHtml, {
      allowedTags: [
        "p", "br", "strong", "em", "b", "i", "u", "s", "h2", "h3", "h4",
        "ul", "ol", "li", "blockquote", "a",
      ],
      allowedAttributes: { a: ["href", "title", "target", "rel"] },
      allowedSchemes: ["http", "https", "mailto"],
      transformTags: {
        a: sanitizeHtml.simpleTransform("a", {
          rel: "noopener noreferrer",
        }),
      },
    });
  }
  return post.body
    .map(
      (section) =>
        `${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ""}${section.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}`,
    )
    .join("");
}

function postJsonLd(post, canonical) {
  const publishedAt = post.publishedAt || post.createdAt;
  return [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: post.title.slice(0, 110),
      description: post.excerpt,
      image: [post.coverImageUrl || `${PUBLIC_ORIGIN}/opengraph.webp`],
      inLanguage: "pt-BR",
      mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
      datePublished: publishedAt,
      dateModified: publishedAt,
      articleSection: post.category,
      keywords: post.keywords?.join(", "),
      author: {
        "@type": "Organization",
        name: "Terapia Que Cura",
        url: PUBLIC_ORIGIN,
      },
      publisher: {
        "@type": "Organization",
        name: "Terapia Que Cura",
        url: PUBLIC_ORIGIN,
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Início",
          item: PUBLIC_ORIGIN,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Blog",
          item: `${PUBLIC_ORIGIN}/blog`,
        },
        {
          "@type": "ListItem",
          position: 3,
          name: post.title,
          item: canonical,
        },
      ],
    },
  ];
}

function postSnapshot(post) {
  const image = post.coverImageUrl
    ? `<img src="${escapeHtml(post.coverImageUrl)}" alt="${escapeHtml(post.coverImageAlt || post.title)}" width="1200" height="630" />`
    : "";
  return layout(
    `<article><a href="/blog">Blog</a><p>${escapeHtml(post.category)}</p><h1>${escapeHtml(post.title)}</h1><p>${escapeHtml(post.subtitle || post.excerpt)}</p>${image}<div>${postBody(post)}</div>${post.crpClosing ? `<p>${escapeHtml(post.crpClosing)}</p>` : ""}</article>`,
  );
}

function blogSnapshot(posts, url) {
  const category = url.searchParams.get("categoria");
  const requestedPage = Math.max(
    1,
    Number.parseInt(url.searchParams.get("pagina") || "1", 10) || 1,
  );
  const filtered = category
    ? posts.filter(
        (post) =>
          post.category
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") === category,
      )
    : posts;
  const totalPages = Math.max(1, Math.ceil(filtered.length / 6));
  const page = Math.min(requestedPage, totalPages);
  const visible = filtered.slice((page - 1) * 6, page * 6);
  const cards = visible
    .map(
      (post) =>
        `<article><p>${escapeHtml(post.category)}</p><h2><a href="/blog/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></h2><p>${escapeHtml(post.excerpt)}</p></article>`,
    )
    .join("");
  return {
    html: layout(
      `<header><h1>Blog</h1><p>Conteúdos sobre saúde mental e bem-estar, escritos de forma simples e acolhedora.</p></header>${cards || "<p>Nenhum post encontrado nesta categoria por enquanto.</p>"}`,
    ),
    page,
  };
}

function categoryNameFromSlug(slug) {
  return BLOG_CATEGORIES.get(slug);
}

function noindexShell() {
  const canonical = PUBLIC_ORIGIN;
  return pageDocument(
    headMarkup({
      title: "Terapia Que Cura",
      description: "Área de acesso da plataforma Terapia Que Cura.",
      canonical,
      robots: "noindex, nofollow",
    }),
    "",
  );
}

function errorDocument(status, title, description) {
  const canonical = `${PUBLIC_ORIGIN}/`;
  return pageDocument(
    headMarkup({
      title: `${title} | Terapia Que Cura`,
      description,
      canonical,
      robots: "noindex, nofollow",
    }),
    layout(`<article><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p><a href="/">Voltar ao início</a></article>`),
  );
}

async function serveAsset(pathname, response) {
  const relative = pathname.replace(/^\/+/, "");
  if (!relative || relative.includes("\0")) return false;
  const filePath = normalize(join(PUBLIC_DIR.pathname, relative));
  if (!filePath.startsWith(normalize(PUBLIC_DIR.pathname))) return false;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    const content = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": relative.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600",
    });
    response.end(content);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function sendHtml(response, status, html, cacheControl = "public, max-age=60") {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  });
  response.end(html);
}

async function handle(request, response) {
  if (!["GET", "HEAD"].includes(request.method || "")) {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }

  const url = new URL(request.url || "/", PUBLIC_ORIGIN);
  const pathname =
    url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : "/";

  if (pathname === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"status":"ok"}');
    return;
  }

  if (await serveAsset(pathname, response)) return;

  if (PRIVATE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    sendHtml(response, 200, noindexShell(), "private, no-store");
    return;
  }

  const page = PUBLIC_PAGES[pathname];
  if (page) {
    let snapshot = publicPageSnapshot(page);
    if (pathname === "/") {
      try {
        const posts = await fetchPublishedPosts();
        snapshot = snapshot.replace(
          "</article>",
          `<section><h2>Conteúdos recentes</h2>${posts
            .slice(0, 3)
            .map(
              (post) =>
                `<article><h3><a href="/blog/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></h3><p>${escapeHtml(post.excerpt)}</p></article>`,
            )
            .join("")}</section></article>`,
        );
      } catch {
        // A home continua útil sem a seção dinâmica; artigos/listagem falham explicitamente.
      }
    }
    const canonical = `${PUBLIC_ORIGIN}${pathname === "/" ? "" : pathname}`;
    sendHtml(
      response,
      200,
      pageDocument(
        headMarkup({
          ...page,
          canonical,
          jsonLd:
            pathname === "/"
              ? [
                  {
                    "@context": "https://schema.org",
                    "@type": "Organization",
                    name: "Terapia Que Cura",
                    url: PUBLIC_ORIGIN,
                  },
                ]
              : [],
        }),
        snapshot,
      ),
    );
    return;
  }

  if (pathname === "/blog" || pathname.startsWith("/blog/")) {
    let posts;
    try {
      posts = await fetchPublishedPosts();
    } catch {
      response.writeHead(503, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "30",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(
        errorDocument(
          503,
          "Conteúdo temporariamente indisponível",
          "Não foi possível carregar o blog agora. Tente novamente em instantes.",
        ),
      );
      return;
    }

    if (pathname === "/blog") {
      const categorySlug = url.searchParams.get("categoria");
      const categoryName = categorySlug
        ? categoryNameFromSlug(categorySlug)
        : undefined;
      if (categorySlug && !categoryName) {
        sendHtml(
          response,
          404,
          errorDocument(
            404,
            "Categoria não encontrada",
            "A categoria de conteúdo solicitada não existe.",
          ),
          "no-store",
        );
        return;
      }
      const title = categoryName
        ? `${categoryName} | Blog Terapia Que Cura`
        : "Blog de saúde mental | Terapia Que Cura";
      const description = categoryName
        ? `Artigos sobre ${categoryName.toLowerCase()} e saúde mental, escritos em linguagem simples e acolhedora.`
        : "Conteúdos sobre psicologia, saúde mental, relacionamentos e bem-estar em linguagem simples e acolhedora.";
      const rendered = blogSnapshot(posts, url);
      const canonicalParams = new URLSearchParams();
      if (categorySlug) canonicalParams.set("categoria", categorySlug);
      if (rendered.page > 1) {
        canonicalParams.set("pagina", String(rendered.page));
      }
      const canonicalQuery = canonicalParams.toString();
      const canonical = `${PUBLIC_ORIGIN}/blog${canonicalQuery ? `?${canonicalQuery}` : ""}`;
      sendHtml(
        response,
        200,
        pageDocument(
          headMarkup({
            title,
            description,
            canonical,
          }),
          rendered.html,
        ),
      );
      return;
    }

    let slug;
    try {
      slug = decodeURIComponent(pathname.slice("/blog/".length));
    } catch {
      sendHtml(
        response,
        404,
        errorDocument(404, "Artigo não encontrado", "O artigo solicitado não existe."),
        "no-store",
      );
      return;
    }
    const post = posts.find((candidate) => candidate.slug === slug);
    if (!post) {
      sendHtml(
        response,
        404,
        errorDocument(404, "Artigo não encontrado", "O artigo solicitado não existe ou não está publicado."),
        "no-store",
      );
      return;
    }

    const canonical = `${PUBLIC_ORIGIN}/blog/${post.slug}`;
    const image = post.coverImageUrl || `${PUBLIC_ORIGIN}/opengraph.webp`;
    sendHtml(
      response,
      200,
      pageDocument(
        headMarkup({
          title: `${post.title} | Terapia Que Cura`,
          description: post.excerpt,
          canonical,
          image,
          type: "article",
          jsonLd: postJsonLd(post, canonical),
          blogJsonLd: true,
        }),
        postSnapshot(post),
      ),
    );
    return;
  }

  sendHtml(
    response,
    404,
    errorDocument(404, "Página não encontrada", "A página solicitada não existe."),
    "no-store",
  );
}

indexTemplate = await readFile(INDEX_PATH, "utf8");
if (!indexTemplate.includes("<!--SEO_CONTENT-->")) {
  throw new Error("Built index.html is missing the SEO_CONTENT marker.");
}

createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) {
      sendHtml(
        response,
        500,
        errorDocument(500, "Erro interno", "Não foi possível carregar esta página."),
        "no-store",
      );
    } else {
      response.destroy();
    }
  });
}).listen(PORT, "0.0.0.0");