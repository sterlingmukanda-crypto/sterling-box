// =============================================
// STERLING BOX IA — GEMINI SANS GOOGLE SEARCH
// + STERLING SCANNER SANS RECHERCHE INTERNET
// Node.js 20+
// =============================================

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { PDFDocument } = require("pdfkit");

const app = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Modèle utilisé pour les conversations et l'analyse documentaire.
const TEXT_MODEL =
  process.env.GEMINI_TEXT_MODEL || "gemini-3.5-flash-lite";

// Modèle utilisé pour comprendre les images.
const VISION_MODEL =
  process.env.GEMINI_VISION_MODEL || "gemini-3.5-flash-lite";

app.use(cors());
app.use(express.json({ limit: "15mb" }));

// Limitation simple pour éviter les générations PDF répétées depuis une même IP.
const pdfRequestsByIp = new Map();
const PDF_RATE_WINDOW_MS = 10 * 60 * 1000;
const PDF_RATE_MAX_REQUESTS = 5;

function limitPdfRequests(req, res, next) {
  const now = Date.now();
  const ip = req.ip || req.socket?.remoteAddress || "unknown";

  for (const [storedIp, entry] of pdfRequestsByIp.entries()) {
    if (entry.resetAt <= now) pdfRequestsByIp.delete(storedIp);
  }

  let entry = pdfRequestsByIp.get(ip);

  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + PDF_RATE_WINDOW_MS };
  }

  if (entry.count >= PDF_RATE_MAX_REQUESTS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader("Retry-After", String(retryAfterSeconds));
    return res.status(429).json({
      error: "Limite temporaire de génération PDF atteinte. Réessaie plus tard."
    });
  }

  entry.count += 1;
  pdfRequestsByIp.set(ip, entry);
  return next();
}

// =============================================
// CONFIGURATION DES IMAGES
// =============================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 5
  },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];

    if (allowed.includes(file.mimetype)) {
      return cb(null, true);
    }

    return cb(
      new Error("Format image non accepté. Utilise JPG, PNG ou WebP.")
    );
  }
});

// =============================================
// INSTRUCTIONS PRINCIPALES
// =============================================

const BASE_SYSTEM = `
Tu es Sterling Box IA, un assistant utile, précis et pédagogique.

MISSION PRINCIPALE :
Tu te concentres prioritairement sur les études,
l'apprentissage, les devoirs et la compréhension des connaissances.

Réponds dans la langue utilisée par l'utilisateur.
Tiens compte de l'historique textuel fourni.

FONCTIONNEMENT SANS RECHERCHE INTERNET :

- Tu ne disposes d'aucun outil de recherche Internet.
- Tu ne dois pas prétendre consulter Google ou Internet.
- Tu réponds à partir des connaissances disponibles dans ton modèle.
- Pour les actualités, les prix, les annonces et les informations récentes,
  précise que tu ne peux pas les vérifier en temps réel.
- Ne présente jamais une information incertaine comme un fait confirmé.
- Si tu ne connais pas la réponse, dis-le clairement.
- Ne fabrique jamais de sources, de liens ou de références.

POUR LES ÉTUDES :

- Explique les notions progressivement.
- Décompose les exercices en étapes.
- Montre les calculs lorsque c'est nécessaire.
- Vérifie les résultats.
- Donne des exemples simples et pédagogiques.
- Aide l'élève à comprendre plutôt qu'à simplement recopier une réponse.

Reste adapté à un public adolescent.
`;

// =============================================
// INSTRUCTIONS DU MODULE DE VISION
// =============================================

const VISION_SYSTEM = `
Tu es le module de vision de Sterling Box IA.

Tu dois analyser toutes les images réellement jointes à la requête.

Certaines images peuvent provenir du message actuel et d'autres
de messages précédents de la même conversation.

Si l'utilisateur fait référence à une ancienne photo, utilise
les images de contexte explicitement jointes à cette requête.

Ne prétends jamais voir une image qui n'est pas jointe.
Ne suppose jamais qu'une image d'une autre conversation est disponible.

Décris ce qui est réellement visible et distingue les faits
des suppositions.

Pour reconnaître un personnage fictif, examine les indices visuels.
Si tu ne peux pas déterminer son identité avec suffisamment
de certitude, explique pourquoi.

Ne tente jamais d'identifier une personne réelle uniquement
à partir de son visage.

Pour une photo de devoir :

- Commence par lire fidèlement l'énoncé.
- Signale les parties floues.
- Ne devine pas les mots illisibles.
- Résous ensuite l'exercice étape par étape si demandé.
- Montre les calculs et vérifie le résultat.

Reste adapté à un public adolescent.

${BASE_SYSTEM}
`;

// =============================================
// NETTOYAGE DE L'HISTORIQUE
// =============================================

function cleanHistory(messages) {
  if (!Array.isArray(messages)) return [];

  const cleaned = [];

  for (const item of messages.slice(-30)) {
    if (!item || typeof item.content !== "string") continue;

    const content = item.content.trim();
    if (!content) continue;

    const role =
      item.role === "assistant" || item.role === "model"
        ? "model"
        : "user";

    const previous = cleaned[cleaned.length - 1];

    if (previous && previous.role === role) {
      previous.parts[0].text += "\n\n" + content;
    } else {
      cleaned.push({
        role,
        parts: [{ text: content }]
      });
    }
  }

  return cleaned;
}

// =============================================
// APPEL GEMINI SANS RECHERCHE INTERNET
// =============================================

async function callGemini({ model, contents, systemInstruction }) {
  if (!GEMINI_API_KEY) {
    const error = new Error(
      "Clé GEMINI_API_KEY manquante dans les variables d'environnement."
    );
    error.status = 503;
    throw error;
  }

  const endpoint =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const requestBody = {
    systemInstruction: {
      parts: [{ text: systemInstruction }]
    },
    contents,
    generationConfig: {
      temperature: 0.35,
      maxOutputTokens: 4096
    }
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      body: JSON.stringify(requestBody)
    });
  } catch (networkError) {
    const error = new Error(
      `Impossible de joindre l'API Gemini : ${networkError.message}`
    );
    error.status = 502;
    throw error;
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.error?.message || `Erreur Gemini (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  const candidate = data?.candidates?.[0];
  const answer = (candidate?.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();

  if (!answer) {
    const reason = candidate?.finishReason
      ? ` Raison : ${candidate.finishReason}.`
      : "";
    throw new Error(`Gemini n'a pas renvoyé de réponse.${reason}`);
  }

  return { answer };
}

// =============================================
// OUTILS DE GENERATION PDF
// =============================================

function safePdfText(value) {
  const replacements = {
    "œ": "oe", "Œ": "OE", "æ": "ae", "Æ": "AE",
    "’": "'", "‘": "'", "“": '"', "”": '"',
    "–": "-", "—": "-", "−": "-", "…": "...",
    "•": "-", "→": "->", "←": "<-", "€": "EUR",
    "π": "pi", "θ": "theta", "Δ": "Delta", "≤": "<=",
    "≥": ">=", "×": "x", "÷": "/", "√": "racine de",
    "∞": "infini", "α": "alpha", "β": "beta", "γ": "gamma",
    "≈": "environ", "≠": "différent de", "∑": "somme"
  };

  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/[\u0100-\uFFFF]/g, character => replacements[character] ?? "");
}

function stripInlineMarkdown(value) {
  return safePdfText(value)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, "$1")
    .replace(/~~(.*?)~~/g, "$1");
}

function addPdfBody(doc, content) {
  const lines = safePdfText(content).split("\n");
  let inCodeBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      doc.moveDown(0.25);
      continue;
    }

    if (!line.trim()) {
      doc.moveDown(0.45);
      continue;
    }

    if (/^\s*[-*_]{3,}\s*$/.test(line)) {
      doc.moveDown(0.3);
      doc.moveTo(doc.page.margins.left, doc.y)
        .lineTo(doc.page.width - doc.page.margins.right, doc.y)
        .strokeColor("#CBD5E1")
        .lineWidth(0.7)
        .stroke();
      doc.moveDown(0.5);
      continue;
    }

    if (inCodeBlock) {
      doc.font("Courier")
        .fontSize(8.5)
        .fillColor("#273449")
        .text(stripInlineMarkdown(line), {
          lineGap: 2,
          indent: 10
        });
      continue;
    }

    const heading = line.match(/^\s*(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const sizes = { 1: 17, 2: 14, 3: 11.5 };
      doc.moveDown(level === 1 ? 0.8 : 0.5);
      doc.font("Helvetica-Bold")
        .fontSize(sizes[level])
        .fillColor("#243B64")
        .text(stripInlineMarkdown(heading[2]), { lineGap: 2 });
      doc.moveDown(0.25);
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bullet) {
      doc.font("Helvetica")
        .fontSize(10.5)
        .fillColor("#202938")
        .text(`- ${stripInlineMarkdown(bullet[1])}`, {
          indent: 12,
          hanging: 4,
          lineGap: 3
        });
      continue;
    }

    const numbered = line.match(/^\s*(\d+[.)])\s+(.+)$/);
    if (numbered) {
      doc.font("Helvetica")
        .fontSize(10.5)
        .fillColor("#202938")
        .text(`${numbered[1]} ${stripInlineMarkdown(numbered[2])}`, {
          indent: 12,
          hanging: 4,
          lineGap: 3
        });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      doc.font("Helvetica-Oblique")
        .fontSize(10)
        .fillColor("#526174")
        .text(stripInlineMarkdown(line.replace(/^\s*>\s?/, "")), {
          indent: 18,
          lineGap: 3
        });
      continue;
    }

    // Les tableaux Markdown restent lisibles sous forme de lignes séparées.
    const paragraph = stripInlineMarkdown(line)
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .replace(/\s*\|\s*/g, "   |   ");

    if (/^\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+$/.test(line)) {
      continue;
    }

    doc.font("Helvetica")
      .fontSize(10.5)
      .fillColor("#202938")
      .text(paragraph, {
        align: "left",
        lineGap: 4,
        paragraphGap: 3
      });
  }
}

function createPdfBuffer({ title, content }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 56, bottom: 56, left: 54, right: 54 },
      info: {
        Title: safePdfText(title),
        Author: "Sterling Box IA",
        Subject: "Document généré par Sterling Box IA"
      }
    });

    const chunks = [];

    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.font("Helvetica-Bold")
      .fontSize(21)
      .fillColor("#243B64")
      .text(safePdfText(title), { align: "center" });

    doc.moveDown(0.4);
    doc.font("Helvetica")
      .fontSize(8.5)
      .fillColor("#64748B")
      .text(
        `Document créé avec Sterling Box IA - ${new Date().toLocaleDateString("fr-FR")}`,
        { align: "center" }
      );

    doc.moveDown(1.4);
    addPdfBody(doc, content);
    doc.end();
  });
}

function makePdfFilename(title) {
  const slug = safePdfText(title)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 55);

  return `sterling-box-${slug || "document"}.pdf`;
}

// =============================================
// PAGE PRINCIPALE
// =============================================

app.get("/", (_req, res) => {
  res.json({
    name: "Sterling Box IA",
    status: "online",
    provider: "Google Gemini",
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL,
    googleSearch: false,
    scanner: true,
    pdfGeneration: true,
    geminiConfigured: Boolean(GEMINI_API_KEY),
    mission: "Études et apprentissage"
  });
});

// =============================================
// ÉTAT DU SERVEUR
// =============================================

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(GEMINI_API_KEY),
    googleSearchEnabled: false,
    scannerEnabled: true,
    pdfGenerationEnabled: true
  });
});

// =============================================
// CONVERSATION TEXTE
// POST /chat
// =============================================

app.post("/chat", async (req, res) => {
  try {
    const messages = cleanHistory(req.body?.messages);

    const system =
      typeof req.body?.system === "string" ? req.body.system : "";

    if (!messages.length) {
      return res.status(400).json({
        error: "Aucun message valide n'a été envoyé."
      });
    }

    const result = await callGemini({
      model: TEXT_MODEL,
      contents: messages,
      systemInstruction: `${BASE_SYSTEM}\n\n${system}`.trim()
    });

    return res.json({
      reply: result.answer,
      response: result.answer,
      searchUsed: false,
      sources: [],
      searchQueries: [],
      searchSuggestionsHtml: null
    });
  } catch (error) {
    console.error("Erreur /chat:", error);

    return res.status(error.status || 500).json({
      error: error.message || "Erreur serveur."
    });
  }
});

// =============================================
// GENERATION DE DOCUMENTS PDF TELECHARGEABLES
// POST /generate-pdf
// Body : { title, prompt } OU { title, content }
// =============================================

app.post("/generate-pdf", limitPdfRequests, async (req, res) => {
  try {
    const titleInput =
      typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const title = (titleInput || "Document Sterling Box IA").slice(0, 120);

    const prompt =
      typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    const suppliedContent =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";

    if (!prompt && !suppliedContent) {
      return res.status(400).json({
        error: "Indique un prompt ou un contenu à convertir en PDF."
      });
    }

    if (prompt.length > 8000) {
      return res.status(413).json({
        error: "La demande est trop longue. Limite : 8 000 caractères."
      });
    }

    if (suppliedContent.length > 60000) {
      return res.status(413).json({
        error: "Le contenu est trop long pour un seul PDF. Limite : 60 000 caractères."
      });
    }

    let documentContent = suppliedContent;

    // Si content est fourni, il est exporté directement.
    // Sinon, Gemini rédige le document à partir du prompt.
    if (!documentContent) {
      const generated = await callGemini({
        model: TEXT_MODEL,
        contents: [
          {
            role: "user",
            parts: [{
              text:
                `Titre souhaité : ${title}\n\n` +
                `Consigne de rédaction : ${prompt}\n\n` +
                "Rédige le contenu complet du document demandé. " +
                "Organise-le avec des titres Markdown (#, ##, ###), " +
                "des paragraphes et des listes lorsque cela aide la lecture. " +
                "N'ajoute pas de phrase d'introduction adressée à l'utilisateur. " +
                "N'invente pas de sources ni de références. " +
                "Réponds dans la langue de la demande."
            }]
          }
        ],
        systemInstruction:
          `${BASE_SYSTEM}\n\nTu prépares des documents clairs, structurés et faciles à lire.`
      });

      documentContent = generated.answer;
    }

    const pdfBuffer = await createPdfBuffer({
      title,
      content: documentContent
    });

    const filename = makePdfFilename(title);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(pdfBuffer.length));
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");

    return res.status(200).send(pdfBuffer);
  } catch (error) {
    console.error("Erreur /generate-pdf:", error);

    return res.status(error.status || 500).json({
      error: error.message || "Impossible de générer le PDF."
    });
  }
});

// =============================================
// ANALYSE D'IMAGES
// POST /understand-image
// =============================================

app.post(
  "/understand-image",
  upload.fields([
    { name: "images", maxCount: 5 },
    { name: "image", maxCount: 1 }
  ]),
  async (req, res) => {
    try {
      const files = [
        ...(req.files?.images || []),
        ...(req.files?.image || [])
      ].slice(0, 5);

      if (!files.length) {
        return res.status(400).json({
          error: "Aucune image n'a été jointe."
        });
      }

      const prompt =
        typeof req.body?.prompt === "string" && req.body.prompt.trim()
          ? req.body.prompt.trim()
          : "Analyse les images jointes et explique ce qui est visible.";

      const extraSystem =
        typeof req.body?.system === "string" ? req.body.system : "";

      const parts = [
        {
          text:
            `Demande et contexte de l'utilisateur :\n${prompt}\n\n` +
            "Il peut y avoir plusieurs images. Examine chacune d'elles.\n\n" +
            extraSystem
        }
      ];

      for (const file of files) {
        parts.push({
          inlineData: {
            mimeType: file.mimetype,
            data: file.buffer.toString("base64")
          }
        });
      }

      const result = await callGemini({
        model: VISION_MODEL,
        contents: [
          {
            role: "user",
            parts
          }
        ],
        systemInstruction: VISION_SYSTEM
      });

      return res.json({
        reply: result.answer,
        response: result.answer
      });
    } catch (error) {
      console.error("Erreur /understand-image:", error);

      return res.status(error.status || 500).json({
        error: error.message || "Erreur d'analyse d'image."
      });
    }
  }
);

// =============================================
// STERLING SCANNER SANS RECHERCHE INTERNET
// POST /scanner
// =============================================

app.post(
  "/scanner",
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: "Aucune image n'a été envoyée."
        });
      }

      const type = req.body?.type === "real" ? "real" : "fictional";

      const question =
        typeof req.body?.question === "string"
          ? req.body.question.trim().slice(0, 2000)
          : "";

      // ÉTAPE 1 : ANALYSE VISUELLE
      const visualPrompt = `
Tu es le moteur d'analyse visuelle de Sterling Scanner.

Examine minutieusement l'image jointe.

Analyse les éléments visibles :

1. Apparence générale.
2. Traits visuels observables.
3. Coiffure et couleur des cheveux.
4. Vêtements et accessoires.
5. Expression et posture.
6. Décor et arrière-plan.
7. Style artistique.
8. Qualité de l'image.
9. Indices visuels distinctifs.
10. Textes, logos et noms lisibles.

Type demandé :
${type === "fictional" ? "Personnage fictif" : "Personnalité réelle"}

Question complémentaire :
${question || "Aucune"}

Décris les observations avec précision.
Sépare les faits visibles des hypothèses.
Ne présente pas une ressemblance comme une identification certaine.
Ne tente pas d'identifier une personne réelle uniquement à partir de son visage.
`;

      const visualResult = await callGemini({
        model: VISION_MODEL,
        contents: [
          {
            role: "user",
            parts: [
              { text: visualPrompt },
              {
                inlineData: {
                  mimeType: req.file.mimetype,
                  data: req.file.buffer.toString("base64")
                }
              }
            ]
          }
        ],
        systemInstruction: VISION_SYSTEM
      });

      // ÉTAPE 2 : ANALYSE DOCUMENTAIRE
      // Sans Google Search ni accès Internet.
      const researchPrompt = `
Tu es le module de connaissances de Sterling Scanner.

Voici l'analyse visuelle :
${visualResult.answer}

Type demandé :
${type === "fictional" ? "Personnage fictif" : "Personnalité réelle"}

Question :
${question || "Analyse les informations disponibles."}

Utilise uniquement les connaissances disponibles dans ton modèle
et les indices visibles dans l'image.

Pour un personnage fictif, indique les correspondances possibles,
l'œuvre concernée et les raisons de ta proposition.

Pour une personnalité réelle, ne tente pas de l'identifier
à partir de son visage. Tu peux expliquer des informations publiques
si son nom ou des indices documentaires sont fournis.

Ne prétends pas avoir consulté Internet.
Ne fabrique aucune source, date, œuvre ou information.
Si tu n'es pas certain, indique clairement tes limites.
`;

      const researchResult = await callGemini({
        model: TEXT_MODEL,
        contents: [
          {
            role: "user",
            parts: [{ text: researchPrompt }]
          }
        ],
        systemInstruction: BASE_SYSTEM
      });

      return res.json({
        ok: true,
        analysis: visualResult.answer,
        research: researchResult.answer,
        sources: [],
        searchQueries: [],
        searchUsed: false
      });
    } catch (error) {
      console.error("Erreur /scanner:", error);

      return res.status(error.status || 500).json({
        error: error.message || "Erreur du Sterling Scanner."
      });
    }
  }
);

// =============================================
// GESTION DES ERREURS
// =============================================

app.use((error, _req, res, _next) => {
  if (
    error instanceof multer.MulterError ||
    error.message?.includes("Format image")
  ) {
    return res.status(400).json({
      error: error.message
    });
  }

  console.error("Erreur serveur:", error);

  return res.status(500).json({
    error: "Une erreur serveur est survenue."
  });
});

// =============================================
// DÉMARRAGE
// =============================================

app.listen(PORT, () => {
  console.log(`Sterling Box IA démarré sur le port ${PORT}`);
  console.log(`Gemini configuré : ${Boolean(GEMINI_API_KEY)}`);
  console.log(`Modèle texte : ${TEXT_MODEL}`);
  console.log(`Modèle vision : ${VISION_MODEL}`);
  console.log("Google Search : désactivé");
  console.log("Génération PDF : disponible sur /generate-pdf");
  console.log("Sterling Scanner : disponible sans Internet");
  console.log("Mission : études et apprentissage");
});
      
