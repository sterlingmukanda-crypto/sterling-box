
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
  origin: process.env.ALLOWED_ORIGIN || "*"
}));

app.use(express.json({ limit: "20mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024
  }
});

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

// Modèle texte corrigé
const TEXT_MODEL =
  process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-120b";

// Modèle d'analyse d'image
const VISION_MODEL =
  process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

function getApiKey() {
  return process.env.GROQ_API_KEY;
}

async function groqRequest(body) {
  const apiKey = getApiKey();

  if (!apiKey) {
    throw new Error("La clé GROQ_API_KEY n'est pas configurée sur le serveur.");
  }

  const response = await fetch(GROQ_API_URL, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data?.error?.message || `Erreur Groq (${response.status})`
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

function sendError(res, error) {
  console.error("Erreur serveur :", error.message);

  if (error.status === 429) {
    return res.status(429).json({
      error: "La limite de requêtes Groq est atteinte. Réessaie un peu plus tard."
    });
  }

  if (error.status === 401 || error.status === 403) {
    return res.status(error.status).json({
      error: "La clé Groq est invalide ou n'a pas les autorisations nécessaires."
    });
  }

  if (error.status === 400) {
    return res.status(400).json({
      error: error.message
    });
  }

  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return res.status(504).json({
      error: "Le délai de réponse est dépassé. Réessaie."
    });
  }

  return res.status(500).json({
    error: error.message || "Une erreur interne est survenue."
  });
}

// Vérification du serveur
app.get("/", (req, res) => {
  res.json({
    name: "Sterling Box IA",
    status: "online",
    provider: "Groq",
    groqConfigured: Boolean(getApiKey()),
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL
  });
});

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    groqConfigured: Boolean(getApiKey())
  });
});

// Conversation avec l'IA
app.post("/chat", async (req, res) => {
  try {
    const { messages, system } = req.body || {};

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Aucun message valide n'a été fourni."
      });
    }

    const conversation = [];

    if (system) {
      conversation.push({
        role: "system",
        content: String(system)
      });
    }

    for (const message of messages) {
      if (
        !message ||
        !["user", "assistant"].includes(message.role) ||
        typeof message.content !== "string"
      ) {
        continue;
      }

      conversation.push({
        role: message.role,
        content: message.content
      });
    }

    if (conversation.length === 0) {
      return res.status(400).json({
        error: "La conversation est vide."
      });
    }

    const data = await groqRequest({
      model: TEXT_MODEL,
      messages: conversation,
      temperature: 0.7,
      max_tokens: 4096
    });

    const output = data.choices?.[0]?.message?.content;

    if (!output) {
      return res.status(502).json({
        error: "Groq n'a renvoyé aucune réponse."
      });
    }

    res.json({ output });

  } catch (error) {
    sendError(res, error);
  }
});

// Analyse d'image
app.post(
  "/understand-image",
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: "Aucune image n'a été envoyée."
        });
      }

      const mimeType = req.file.mimetype;

      if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
        return res.status(400).json({
          error: "Format non pris en charge. Utilise JPG, PNG ou WEBP."
        });
      }

      const base64 = req.file.buffer.toString("base64");
      const imageUrl = `data:${mimeType};base64,${base64}`;

      const prompt =
        req.body?.prompt ||
        "Décris cette image et réponds précisément aux questions que l'on peut se poser à son sujet.";

      const data = await groqRequest({
        model: VISION_MODEL,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: prompt
              },
              {
                type: "image_url",
                image_url: {
                  url: imageUrl
                }
              }
            ]
          }
        ],
        temperature: 0.5,
        max_tokens: 2048
      });

      const output = data.choices?.[0]?.message?.content;

      if (!output) {
        return res.status(502).json({
          error: "Le modèle n'a renvoyé aucune analyse."
        });
      }

      res.json({ output });

    } catch (error) {
      sendError(res, error);
    }
  }
);

// Démarrage
app.listen(PORT, () => {
  console.log(`Sterling Box IA démarré sur le port ${PORT}`);
  console.log(`Modèle texte : ${TEXT_MODEL}`);
  console.log(`Modèle vision : ${VISION_MODEL}`);
  console.log(`Clé Groq configurée : ${Boolean(getApiKey())}`);
});
  
