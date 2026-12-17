// =============================================
// STERLING BOX IA — GEMINI SANS GOOGLE SEARCH
// + STERLING SCANNER SANS RECHERCHE INTERNET
// Node.js 20+
// =============================================

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");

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
    scannerEnabled: true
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
  console.log("Sterling Scanner : disponible sans Internet");
  console.log("Mission : études et apprentissage");
});
