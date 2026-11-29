
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const TEXT_MODEL = process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-120b";
const VISION_MODEL = process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

app.use(cors());
app.use(express.json({ limit: "30mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

function publicStatus() {
  return {
    ok: true,
    name: "Sterling Box IA",
    status: "online",
    provider: "Groq",
    groqConfigured: Boolean(GROQ_API_KEY),
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL
  };
}

app.get("/", (_req, res) => {
  res.json(publicStatus());
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    groqConfigured: Boolean(GROQ_API_KEY)
  });
});

function isValidImageDataUrl(value) {
  return typeof value === "string" &&
    /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(value);
}

function normalizeMessages(body) {
  let source = [];

  if (Array.isArray(body.messages)) {
    source = body.messages;
  } else {
    if (Array.isArray(body.history)) {
      source = body.history;
    }

    if (typeof body.message === "string" && body.message.trim()) {
      const lastUser = [...source].reverse().find(item => item?.role === "user");
      const lastContent = typeof lastUser?.content === "string"
        ? lastUser.content
        : null;

      if (lastContent !== body.message) {
        source = source.concat([
          { role: "user", content: body.message }
        ]);
      }
    }
  }

  const messages = [];
  let containsImage = false;

  for (const item of source) {
    if (!item || !["system", "user", "assistant"].includes(item.role)) {
      continue;
    }

    if (typeof item.content === "string") {
      messages.push({
        role: item.role,
        content: item.content.slice(0, 30000)
      });
      continue;
    }

    if (Array.isArray(item.content)) {
      const parts = [];

      for (const part of item.content) {
        if (part?.type === "text" && typeof part.text === "string") {
          parts.push({
            type: "text",
            text: part.text.slice(0, 20000)
          });
        } else if (part?.type === "image_url") {
          const url = part.image_url?.url;

          if (!isValidImageDataUrl(url)) {
            throw new Error(
              "Une image de l'historique a un format non pris en charge."
            );
          }

          parts.push({
            type: "image_url",
            image_url: { url }
          });

          containsImage = true;
        }
      }

      if (parts.length) {
        messages.push({
          role: item.role,
          content: parts
        });
      }
    }
  }

  if (typeof body.system === "string" && body.system.trim()) {
    messages.unshift({
      role: "system",
      content: body.system.slice(0, 12000)
    });
  }

  if (!messages.some(m => m.role === "user")) {
    throw new Error("Aucun message utilisateur n'a été fourni.");
  }

  return {
    messages,
    containsImage
  };
}

async function callGroq(messages, model, temperature = 0.4) {
  if (!GROQ_API_KEY) {
    const error = new Error(
      "La clé GROQ_API_KEY n'est pas configurée sur le serveur."
    );
    error.status = 503;
    throw error;
  }

  const response = await fetch(GROQ_URL, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${GROQ_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: 4096
    })
  });

  const raw = await response.text();

  let data;

  try {
    data = JSON.parse(raw);
  } catch {
    data = {
      error: {
        message: raw || "Réponse Groq illisible."
      }
    };
  }

  if (!response.ok) {
    const message =
      data?.error?.message ||
      `Erreur Groq HTTP ${response.status}`;

    const error = new Error(message);
    error.status = response.status >= 400 && response.status < 600
      ? response.status
      : 502;

    throw error;
  }

  const output = data?.choices?.[0]?.message?.content;

  if (typeof output !== "string" || !output.trim()) {
    throw new Error("Groq n'a renvoyé aucun texte.");
  }

  return output.trim();
}

app.post("/chat", async (req, res) => {
  try {
    const {
      messages,
      containsImage
    } = normalizeMessages(req.body || {});

    const model = containsImage
      ? VISION_MODEL
      : TEXT_MODEL;

    const output = await callGroq(
      messages,
      model,
      containsImage ? 0.2 : 0.45
    );

    res.json({
      ok: true,
      output,
      model
    });

  } catch (error) {
    console.error("Erreur /chat :", error);

    res.status(error.status || 500).json({
      ok: false,
      error: error.message || "Erreur interne du serveur."
    });
  }
});

app.post("/understand-image", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: "Aucune image reçue."
      });
    }

    if (!GROQ_API_KEY) {
      return res.status(503).json({
        ok: false,
        error: "La clé GROQ_API_KEY n'est pas configurée."
      });
    }

    const mime = req.file.mimetype;

    if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) {
      return res.status(415).json({
        ok: false,
        error: "Format image non pris en charge. Utilise JPG, PNG ou WebP."
      });
    }

    const base64 = req.file.buffer.toString("base64");
    const dataUrl = `data:${mime};base64,${base64}`;

    const question = String(
      req.body?.question ||
      req.body?.prompt ||
      "Décris cette image avec précision."
    ).slice(0, 4000);

    const system = String(
      req.body?.system ||
      "Tu es Sterling IA, un assistant pédagogique."
    ).slice(0, 12000);

    const messages = [
      {
        role: "system",
        content: `${system}

Analyse uniquement les éléments visibles. N'invente pas de détails. Si un texte ou un objet est illisible ou incertain, indique-le clairement.`
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: question
          },
          {
            type: "image_url",
            image_url: {
              url: dataUrl
            }
          }
        ]
      }
    ];

    const output = await callGroq(
      messages,
      VISION_MODEL,
      0.2
    );

    res.json({
      ok: true,
      output,
      model: VISION_MODEL
    });

  } catch (error) {
    console.error("Erreur /understand-image :", error);

    res.status(error.status || 500).json({
      ok: false,
      error: error.message || "L'analyse de l'image a échoué."
    });
  }
});

app.use((error, _req, res, _next) => {
  console.error("Erreur serveur :", error);

  res.status(error.status || 500).json({
    ok: false,
    error: error.message || "Erreur interne du serveur."
  });
});

app.listen(PORT, () => {
  console.log(`Sterling Box IA en ligne sur le port ${PORT}`);
  console.log(`Groq configuré : ${Boolean(GROQ_API_KEY)}`);
  console.log(`Modèle texte : ${TEXT_MODEL}`);
  console.log(`Modèle vision : ${VISION_MODEL}`);
});
