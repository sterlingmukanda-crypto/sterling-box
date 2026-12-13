require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "20mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 5
  }
});

const API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || "gemini-3.5-flash-lite";
const VISION_MODEL = process.env.GEMINI_VISION_MODEL || "gemini-3.5-flash-lite";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";

const BASE_SYSTEM = `
Tu es Sterling Box IA, un assistant utile, clair et pédagogique.
Ta priorité est d'aider l'utilisateur à comprendre, apprendre, créer et résoudre ses problèmes.
Réponds dans la langue utilisée par l'utilisateur.
Pour les informations récentes, utilise Google Search si disponible et utile.
N'invente jamais de sources ou de résultats de recherche.
`;

const VISION_SYSTEM = `
Tu es le module de compréhension visuelle de Sterling Box IA.
Décris précisément ce qui est visible.
Distingue les observations des suppositions.
Signale les éléments incertains.
`;

function getTextFromResponse(data) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  return parts.map(part => part.text || "").join("\n").trim();
}

function extractGroundingData(data) {
  const candidate = data?.candidates?.[0] || {};
  const metadata =
    candidate.groundingMetadata ||
    candidate.grounding_metadata ||
    {};

  const chunks =
    metadata.groundingChunks ||
    metadata.grounding_chunks ||
    [];

  const sources = chunks.map(chunk => {
    const web = chunk.web || chunk;
    const url = web.uri || web.url;

    return url ? {
      title: web.title || web.name || url,
      url
    } : null;
  }).filter(Boolean);

  const searchQueries =
    metadata.webSearchQueries ||
    metadata.web_search_queries ||
    [];

  const searchEntryPoint =
    metadata.searchEntryPoint ||
    metadata.search_entry_point ||
    {};

  return {
    sources,
    searchQueries,
    searchSuggestionsHtml:
      searchEntryPoint.renderedContent ||
      searchEntryPoint.rendered_content ||
      null,
    searchUsed: Boolean(sources.length || searchQueries.length)
  };
}

async function callGemini({
  model,
  contents,
  systemInstruction,
  useGoogleSearch = false
}) {
  if (!API_KEY) {
    throw new Error("GEMINI_API_KEY est absente des variables d'environnement.");
  }

  const requestBody = {
    systemInstruction: {
      parts: [{ text: systemInstruction || BASE_SYSTEM }]
    },
    contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 8192
    }
  };

  if (useGoogleSearch) {
    requestBody.tools = [{ google_search: {} }];
  }

  const response = await fetch(
    `${GEMINI_URL}/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": API_KEY
      },
      body: JSON.stringify(requestBody)
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data?.error?.message || `Erreur Gemini (${response.status}).`
    );
    error.status = response.status;
    error.geminiDetails = data;
    throw error;
  }

  return {
    reply: getTextFromResponse(data),
    grounding: extractGroundingData(data)
  };
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];

  return messages
    .filter(message =>
      message && typeof message.content === "string"
    )
    .map(message => ({
      role:
        message.role === "assistant" || message.role === "model"
          ? "model"
          : "user",
      parts: [{ text: message.content }]
    }));
}

function imageToPart(file) {
  return {
    inlineData: {
      mimeType: file.mimetype,
      data: file.buffer.toString("base64")
    }
  };
}

function validateImage(file) {
  return file &&
    ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype);
}

app.get("/", (req, res) => {
  res.json({
    name: "Sterling Box IA",
    status: "online",
    googleSearchEnabled: true
  });
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    service: "Sterling Box IA",
    googleSearchEnabled: true,
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL
  });
});

app.post("/chat", async (req, res) => {
  try {
    const { messages, system } = req.body || {};
    const contents = normalizeMessages(messages);

    if (!contents.length) {
      return res.status(400).json({
        ok: false,
        error: "Aucun message valide n'a été envoyé."
      });
    }

    const result = await callGemini({
      model: TEXT_MODEL,
      contents,
      systemInstruction: system || BASE_SYSTEM,
      useGoogleSearch: true
    });

    res.json({
      ok: true,
      reply: result.reply,
      response: result.reply,
      sources: result.grounding.sources,
      searchQueries: result.grounding.searchQueries,
      searchSuggestionsHtml: result.grounding.searchSuggestionsHtml,
      searchUsed: result.grounding.searchUsed
    });

  } catch (error) {
    console.error("Erreur /chat:", error);

    res.status(error.status || 500).json({
      ok: false,
      error: error.message,
      geminiDetails: error.geminiDetails || null
    });
  }
});

app.post("/understand-image", upload.array("images", 5), async (req, res) => {
  try {
    const files = req.files?.length
      ? req.files
      : (req.file ? [req.file] : []);

    if (!files.length) {
      return res.status(400).json({
        ok: false,
        error: "Aucune image reçue."
      });
    }

    if (!files.every(validateImage)) {
      return res.status(400).json({
        ok: false,
        error: "Formats acceptés : JPG, PNG et WebP."
      });
    }

    const question =
      req.body?.question || "Décris et analyse cette image.";

    const parts = [
      { text: question },
      ...files.map(imageToPart)
    ];

    const result = await callGemini({
      model: VISION_MODEL,
      contents: [{ role: "user", parts }],
      systemInstruction: `${BASE_SYSTEM}\n${VISION_SYSTEM}`,
      useGoogleSearch: false
    });

    res.json({
      ok: true,
      reply: result.reply,
      response: result.reply,
      sources: [],
      searchQueries: [],
      searchUsed: false
    });

  } catch (error) {
    console.error("Erreur /understand-image:", error);

    res.status(error.status || 500).json({
      ok: false,
      error: error.message,
      geminiDetails: error.geminiDetails || null
    });
  }
});

app.post("/scanner", upload.single("image"), async (req, res) => {
  try {
    const file = req.file;
    const type = req.body?.type === "fictional"
      ? "fictional"
      : "real";

    const question =
      req.body?.question || "Analyse cette image.";

    if (!file) {
      return res.status(400).json({
        ok: false,
        error: "Aucune image reçue."
      });
    }

    if (!validateImage(file)) {
      return res.status(400).json({
        ok: false,
        error: "Formats acceptés : JPG, PNG et WebP."
      });
    }

    const visualResult = await callGemini({
      model: VISION_MODEL,
      contents: [{
        role: "user",
        parts: [
          {
            text: `${question}
Type de scan : ${type}.
Décris ce que tu observes et les incertitudes.`
          },
          imageToPart(file)
        ]
      }],
      systemInstruction: `${BASE_SYSTEM}\n${VISION_SYSTEM}`,
      useGoogleSearch: false
    });

    const researchPrompt = `
Voici l'analyse visuelle :

${visualResult.reply}

Type de scan : ${type}.
Question : ${question}

Apporte des informations documentaires utiles.
Utilise Google Search pour vérifier les informations lorsque c'est pertinent.
Distingue les faits vérifiés des hypothèses.
Si l'identification est incertaine, précise-le.
`;

    const researchResult = await callGemini({
      model: TEXT_MODEL,
      contents: [{
        role: "user",
        parts: [{ text: researchPrompt }]
      }],
      systemInstruction: BASE_SYSTEM,
      useGoogleSearch: true
    });

    res.json({
      ok: true,
      analysis: visualResult.reply,
      research: researchResult.reply,
      sources: researchResult.grounding.sources,
      searchQueries: researchResult.grounding.searchQueries,
      searchSuggestionsHtml: researchResult.grounding.searchSuggestionsHtml,
      searchUsed: researchResult.grounding.searchUsed
    });

  } catch (error) {
    console.error("Erreur /scanner:", error);

    res.status(error.status || 500).json({
      ok: false,
      error: error.message,
      geminiDetails: error.geminiDetails || null
    });
  }
});

app.use((error, req, res, next) => {
  console.error("Erreur serveur:", error);

  res.status(error.status || 500).json({
    ok: false,
    error: error.message || "Erreur serveur."
  });
});

app.listen(PORT, () => {
  console.log(`Sterling Box IA démarré sur le port ${PORT}`);
});
