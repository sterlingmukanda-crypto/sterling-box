require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const TEXT_MODEL =
  process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-120b";
const VISION_MODEL =
  process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

const GROQ_URL =
  "https://api.groq.com/openai/v1/chat/completions";

const MAX_IMAGES = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

app.use(cors());
app.use(express.json({ limit: "30mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: MAX_IMAGES,
    fields: 10,
    fieldSize: 12000
  }
});

function publicStatus() {
  return {
    ok: true,
    name: "Sterling Box IA",
    status: "online",
    provider: "Groq",
    groqConfigured: Boolean(GROQ_API_KEY),
    textModel: TEXT_MODEL,
    visionModel: VISION_MODEL,
    maxImagesPerRequest: MAX_IMAGES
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
  return (
    typeof value === "string" &&
    /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/i.test(
      value
    )
  );
}

function normalizeMessages(body) {
  let source = [];

  if (Array.isArray(body.messages)) {
    source = body.messages;
  } else {
    if (Array.isArray(body.history)) {
      source = body.history;
    }

    if (
      typeof body.message === "string" &&
      body.message.trim()
    ) {
      const lastUser = [...source]
        .reverse()
        .find(item => item?.role === "user");

      const lastContent =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : null;

      if (lastContent !== body.message) {
        source = source.concat([
          {
            role: "user",
            content: body.message
          }
        ]);
      }
    }
  }

  const messages = [];
  let containsImage = false;

  for (const item of source) {
    if (
      !item ||
      !["system", "user", "assistant"].includes(item.role)
    ) {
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
        if (
          part?.type === "text" &&
          typeof part.text === "string"
        ) {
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

      if (parts.length > 0) {
        messages.push({
          role: item.role,
          content: parts
        });
      }
    }
  }

  if (
    typeof body.system === "string" &&
    body.system.trim()
  ) {
    messages.unshift({
      role: "system",
      content: body.system.slice(0, 12000)
    });
  }

  if (!messages.some(message => message.role === "user")) {
    throw new Error(
      "Aucun message utilisateur n'a été fourni."
    );
  }

  return {
    messages,
    containsImage
  };
}

async function callGroq(
  messages,
  model,
  temperature = 0.4
) {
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
      Authorization: `Bearer ${GROQ_API_KEY}`,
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
    error.status =
      response.status >= 400 && response.status < 600
        ? response.status
        : 502;

    throw error;
  }

  const output =
    data?.choices?.[0]?.message?.content;

  if (
    typeof output !== "string" ||
    !output.trim()
  ) {
    throw new Error(
      "Groq n'a renvoyé aucun texte exploitable."
    );
  }

  return output.trim();
}

/* =========================
   DISCUSSION TEXTE
========================= */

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
      error:
        error.message ||
        "Erreur interne du serveur."
    });
  }
});

/* =========================
   ANALYSE D'UNE OU PLUSIEURS PHOTOS
========================= */

app.post(
  "/understand-image",
  upload.fields([
    { name: "image", maxCount: MAX_IMAGES },
    { name: "images", maxCount: MAX_IMAGES }
  ]),
  async (req, res) => {
    try {
      const files = [
        ...(req.files?.image || []),
        ...(req.files?.images || [])
      ];

      if (files.length === 0) {
        return res.status(400).json({
          ok: false,
          error: "Aucune image reçue."
        });
      }

      if (files.length > MAX_IMAGES) {
        return res.status(400).json({
          ok: false,
          error: `Tu peux envoyer au maximum ${MAX_IMAGES} images par demande.`
        });
      }

      if (!GROQ_API_KEY) {
        return res.status(503).json({
          ok: false,
          error:
            "La clé GROQ_API_KEY n'est pas configurée."
        });
      }

      for (const file of files) {
        if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
          return res.status(415).json({
            ok: false,
            error:
              "Format image non pris en charge. Utilise JPG, PNG ou WebP."
          });
        }
      }

      const question = String(
        req.body?.question ||
        req.body?.prompt ||
        "Analyse les images jointes avec précision."
      ).slice(0, 4000);

      const system = String(
        req.body?.system ||
        "Tu es Sterling IA, un assistant pédagogique précis et méthodique."
      ).slice(0, 12000);

      const imageInstructions = `
RÈGLES D'ANALYSE DES IMAGES :

- Examine chaque image séparément avant de les relier entre elles.
- Respecte l'ordre dans lequel les images ont été envoyées.
- Ne mélange pas les éléments provenant de photos différentes.
- Ne suppose pas qu'une image contient les mêmes informations qu'une autre.
- Base-toi uniquement sur les éléments réellement visibles.
- Pour un personnage, un objet ou une scène, décris les caractéristiques visibles sans inventer son identité.
- Pour un texte photographié, retranscris les mots et symboles lisibles aussi fidèlement que possible.
- Si une partie est floue, coupée ou ambiguë, signale précisément cette incertitude.
- Ne complète jamais un énoncé illisible en inventant des données.

RÈGLES POUR LES EXERCICES DE MATHÉMATIQUES :

- Commence par retranscrire l'énoncé et les données visibles.
- Vérifie les nombres, signes, unités, exposants et symboles avant de calculer.
- Si une donnée est illisible, demande une photo plus nette au lieu de la deviner.
- Explique la méthode étape par étape.
- Présente les formules utilisées et les étapes intermédiaires.
- Vérifie les opérations et le résultat final.
- Lorsque c'est possible, effectue une vérification indépendante du résultat.
- Distingue clairement les données de l'énoncé, les calculs et la réponse.
- Ne prétends pas avoir vérifié un calcul si tu ne l'as pas réellement refait.
- Adapte les explications au niveau scolaire indiqué par l'utilisateur.

RÈGLES DE RÉPONSE :

- Réponds en français, sauf demande contraire.
- Sois clair, structuré et pédagogique.
- Ne donne pas une réponse certaine lorsque l'image ne permet pas de l'établir.
`;

      const content = [
        {
          type: "text",
          text:
            `${question}\n\n` +
            `Il y a ${files.length} image(s) jointe(s). ` +
            `Analyse-les dans leur ordre d'envoi.\n\n` +
            imageInstructions
        }
      ];

      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        const base64 = file.buffer.toString("base64");
        const dataUrl = `data:${file.mimetype};base64,${base64}`;

        content.push({
          type: "text",
          text: `Image ${index + 1} sur ${files.length} :`
        });

        content.push({
          type: "image_url",
          image_url: {
            url: dataUrl
          }
        });
      }

      const messages = [
        {
          role: "system",
          content: `${system}\n\n${imageInstructions}`
        },
        {
          role: "user",
          content
        }
      ];

      const output = await callGroq(
        messages,
        VISION_MODEL,
        0.1
      );

      res.json({
        ok: true,
        output,
        model: VISION_MODEL,
        imageCount: files.length
      });

    } catch (error) {
      console.error(
        "Erreur /understand-image :",
        error
      );

      res.status(error.status || 500).json({
        ok: false,
        error:
          error.message ||
          "L'analyse des images a échoué."
      });
    }
  }
);

/* =========================
   GESTION DES ERREURS
========================= */

app.use((error, _req, res, _next) => {
  console.error("Erreur serveur :", error);

  let status = error.status || 500;
  let message =
    error.message || "Erreur interne du serveur.";

  if (error instanceof multer.MulterError) {
    status = 400;

    if (error.code === "LIMIT_FILE_SIZE") {
      message =
        "Une image dépasse la limite de 10 Mo.";
    } else if (error.code === "LIMIT_FILE_COUNT") {
      message =
        `Tu peux envoyer au maximum ${MAX_IMAGES} images à la fois.`;
    } else {
      message =
        "Le téléchargement des images a échoué.";
    }
  }

  res.status(status).json({
    ok: false,
    error: message
  });
});

/* =========================
   DÉMARRAGE
========================= */

app.listen(PORT, () => {
  console.log(
    `Sterling Box IA en ligne sur le port ${PORT}`
  );

  console.log(
    `Groq configuré : ${Boolean(GROQ_API_KEY)}`
  );

  console.log(`Modèle texte : ${TEXT_MODEL}`);
  console.log(`Modèle vision : ${VISION_MODEL}`);
  console.log(`Maximum d'images : ${MAX_IMAGES}`);
});
