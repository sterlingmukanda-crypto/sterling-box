
// Sterling Box IA — serveur Gemini
// Node.js 18+ recommandé

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

const app = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || "gemini-2.5-flash";
const VISION_MODEL = process.env.GEMINI_VISION_MODEL || "gemini-2.5-flash";

app.use(cors());
app.use(express.json({ limit: "15mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (allowed.includes(file.mimetype)) return cb(null, true);
    cb(new Error("Format image non accepté. Utilise JPG, PNG ou WebP."));
  }
});

const BASE_SYSTEM = `Tu es Sterling Box IA, un assistant utile, précis et pédagogique.
Réponds dans la langue utilisée par l'utilisateur.
Tiens compte uniquement des messages et images transmis dans la requête actuelle.
Ne prétends jamais voir une image qui n'a pas été jointe.
Si une information est illisible ou incertaine, dis-le clairement au lieu de l'inventer.
Pour les exercices scolaires, explique les étapes clairement et vérifie les calculs.
Reste adapté à un public adolescent.`;

const VISION_SYSTEM = `Tu es le module de vision de Sterling Box IA.
Analyse attentivement toutes les images jointes à la requête actuelle.
Décris ce qui est réellement visible et distingue les faits des suppositions.
Pour une photo de devoir, commence par lire fidèlement l'énoncé. Si une partie est floue, signale-la et ne la devine pas.
Résous ensuite l'exercice étape par étape si l'utilisateur le demande, en montrant les calculs et en vérifiant le résultat.
N'utilise jamais des images d'anciens messages qui ne sont pas jointes à cette requête.
${BASE_SYSTEM}`;

function cleanHistory(messages) {
  if (!Array.isArray(messages)) return [];
  const cleaned = [];

  for (const item of messages.slice(-30)) {
    if (!item || typeof item.content !== "string") continue;

    const role =
      item.role === "assistant" || item.role === "model"
        ? "model"
        : "user";

    const content = item.content.trim();
    if (!content) continue;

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

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_API_KEY
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }]
      },
      contents,
      generationConfig: {
        temperature: 0.35,
        maxOutputTokens: 4096
      }
    })
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.error?.message || `Erreur Gemini (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  const answer = (data?.candidates?.[0]?.content?.parts || [])
    .map(part => part.text || "")
    .join("")
    .trim();

  if (!answer) {
    throw new Error("Gemini n'a pas renvoyé de réponse.");
  }

  return answer;
}

// Vérifier que le serveur fonctionne
app.get("/", (_req, res) => {
  res.json({
    name: "Sterling Box IA",
    status: "online",
    provider: "Google Gemini",
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL,
    geminiConfigured: Boolean(GEMINI_API_KEY)
  });
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(GEMINI_API_KEY)
  });
});

// Conversation texte : POST /chat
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

    const answer = await callGemini({
      model: TEXT_MODEL,
      contents: messages,
      systemInstruction: `${BASE_SYSTEM}\n\n${system}`.trim()
    });

    res.json({
      reply: answer,
      response: answer
    });
  } catch (error) {
    console.error("Erreur /chat:", error);

    res.status(error.status || 500).json({
      error: error.message || "Erreur serveur."
    });
  }
});

// Analyse d'images : POST /understand-image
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
          text: `${VISION_SYSTEM}\n\n${extraSystem}\n\nDemande de l'utilisateur : ${prompt}`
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

      const answer = await callGemini({
        model: VISION_MODEL,
        contents: [
          {
            role: "user",
            parts
          }
        ],
        systemInstruction: VISION_SYSTEM
      });

      res.json({
        reply: answer,
        response: answer
      });
    } catch (error) {
      console.error("Erreur /understand-image:", error);

      res.status(error.status || 500).json({
        error: error.message || "Erreur d'analyse d'image."
      });
    }
  }
);

// Gestion des erreurs de fichiers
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

  res.status(500).json({
    error: "Une erreur serveur est survenue."
  });
});

app.listen(PORT, () => {
  console.log(`Sterling Box IA démarré sur le port ${PORT}`);
  console.log(`Gemini configuré : ${Boolean(GEMINI_API_KEY)}`);
});
  
