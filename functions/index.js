const functions = require("firebase-functions");
const admin = require("firebase-admin");
const express = require("express");
const axios = require("axios");

admin.initializeApp();
const db = admin.firestore();

const app = express();
app.use(express.json());

const runtimeConfig = functions.config();
const VERIFY_TOKEN = process.env.WA_VERIFY_TOKEN ||
  (runtimeConfig.wa && runtimeConfig.wa.verify_token);

// Función para enviar mensajes de WhatsApp usando la API de Meta
async function sendWhatsAppMessage(phoneId, token, to, messageData) {
  try {
    await axios({
      method: "POST",
      url: `https://graph.facebook.com/v18.0/${phoneId}/messages`,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      data: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to,
        ...messageData
      },
    });
  } catch (error) {
    console.error("Error enviando mensaje de WA:", error.response ? error.response.data : error);
  }
}

// Enviar un mensaje de texto simple
async function sendTextMessage(phoneId, token, to, text) {
  await sendWhatsAppMessage(phoneId, token, to, {
    type: "text",
    text: { body: text },
  });
}

// Manejador del flujo conversacional
async function handleUserMessage(phoneId, token, from, messageText) {
  const sessionRef = db.collection('bot_sessions').doc(from);
  const sessionDoc = await sessionRef.get();
  let step = "start";

  if (sessionDoc.exists) {
    step = sessionDoc.data().step;
  }

  const text = messageText.toLowerCase().trim();

  // Reiniciar flujo si el usuario escribe "hola" o "menu"
  if (text === 'hola' || text === 'menu' || text === 'menú' || text === 'inicio') {
    step = "start";
  }

  switch (step) {
    case "start":
      await sendTextMessage(phoneId, token, from, "¡Hola! 📷 Bienvenido a *CLAY*, tu agencia de fotografía premium.\n\n¿En qué te puedo ayudar hoy?\n\nEscribe el número de la opción:\n1️⃣ Ver Fotógrafos\n2️⃣ Agendar una sesión\n3️⃣ Preguntas frecuentes\n4️⃣ Hablar con un humano");
      await sessionRef.set({ step: "main_menu", updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      break;

    case "main_menu":
      if (text === "1") {
        const snapshot = await db.collection('users').where('role', '==', 'photographer').get();
        if (snapshot.empty) {
          await sendTextMessage(phoneId, token, from, "Actualmente estamos actualizando nuestro directorio de fotógrafos. ¡Vuelve pronto!");
          await sessionRef.set({ step: "start" }, { merge: true });
        } else {
          let lista = "Nuestros fotógrafos estrella:\n\n";
          snapshot.forEach(doc => {
            const data = doc.data();
            lista += `📸 *${data.name}*\nEspecialidad: ${data.style || 'Variado'}\n\n`;
          });
          lista += "Escribe *menu* para volver al inicio.";
          await sendTextMessage(phoneId, token, from, lista);
          await sessionRef.set({ step: "start" }, { merge: true });
        }
      } else if (text === "2") {
        await sendTextMessage(phoneId, token, from, "¡Excelente decisión! Para agendar tu sesión, necesitamos saber qué servicio buscas:\n\n1. Sesión en Estudio\n2. Retrato Personal\n3. Editorial / Moda\n\n(Responde con el número del servicio)");
        await sessionRef.set({ step: "booking_service" }, { merge: true });
      } else if (text === "3") {
        await sendTextMessage(phoneId, token, from, "💡 *Preguntas Frecuentes*\n\n*¿Cuánto tarda la entrega?* El plazo depende del servicio y se confirma al cotizar.\n*¿Dónde será la sesión?* El lugar se coordina con el fotógrafo según el tipo de proyecto.\n\nEscribe *menu* para volver o *4* para hablar con el equipo.");
        await sessionRef.set({ step: "start" }, { merge: true });
      } else if (text === "4") {
        await sendTextMessage(phoneId, token, from, "Te he transferido con nuestro equipo humano. Un agente real de CLAY te responderá por este mismo chat en breve. ¡Gracias por tu paciencia!");
        await sessionRef.set({ step: "human" }, { merge: true });
      } else {
        await sendTextMessage(phoneId, token, from, "Opción no válida. Por favor, escribe un número del 1 al 4.");
      }
      break;

    case "booking_service":
      const servicios = ["Sesión en Estudio", "Retrato Personal", "Editorial / Moda"];
      const index = parseInt(text) - 1;
      
      if (index >= 0 && index <= 2) {
        const selectedService = servicios[index];
        await sendTextMessage(phoneId, token, from, `Has seleccionado: *${selectedService}*.\n\n¿Para qué fecha te gustaría agendar? (Ejemplo: 15 de Octubre)`);
        await sessionRef.set({ step: "booking_date", tempService: selectedService }, { merge: true });
      } else {
        await sendTextMessage(phoneId, token, from, "Por favor, responde con un número válido (1, 2 o 3) o escribe *menu* para cancelar.");
      }
      break;

    case "booking_date":
      const date = messageText;
      const sessionData = sessionDoc.data();
      
      // Guardar reserva en Firebase
      await db.collection('bookings').add({
        clientName: `Cliente WA (${from})`,
        clientPhone: from,
        service: sessionData.tempService,
        date: date,
        status: "Pendiente",
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      await sendTextMessage(phoneId, token, from, `✅ ¡Tu solicitud de reserva ha sido registrada!\n\nServicio: ${sessionData.tempService}\nFecha: ${date}\n\nNuestro equipo revisará la disponibilidad y te confirmará por este medio muy pronto. ¡Gracias por confiar en CLAY!`);
      await sessionRef.set({ step: "start" }, { merge: true });
      break;

    case "human":
      // El bot ignora los mensajes hasta que el administrador lo reinicie
      // o el usuario escriba "menu" explícitamente (manejado arriba).
      break;

    default:
      await sendTextMessage(phoneId, token, from, "Lo siento, no entendí eso. Escribe *menu* para ver las opciones disponibles.");
      await sessionRef.set({ step: "start" }, { merge: true });
      break;
  }
}

// Ruta GET para verificar el Webhook (Requerido por Meta)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("WEBHOOK VERIFIED");
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// Ruta POST para recibir mensajes entrantes de WhatsApp
app.post("/webhook", async (req, res) => {
  const body = req.body;

  // Configura las credenciales de WhatsApp fuera del código, mediante variables de entorno
  // o la configuración segura del proyecto Firebase.
  const phoneId = process.env.WA_PHONE_ID || (runtimeConfig.wa && runtimeConfig.wa.phone_id);
  const token = process.env.WA_TOKEN || (runtimeConfig.wa && runtimeConfig.wa.token);

  if (!phoneId || !token) {
    console.error("Faltan las credenciales de WhatsApp en el servidor.");
    return res.sendStatus(500);
  }

  if (body.object) {
    const msgData = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (msgData) {
      const from = msgData.from;

      // Solo respondemos a mensajes de texto por ahora
      if (msgData.type === "text" && msgData.text?.body) {
        const msg_body = msgData.text.body;

        try {
          await handleUserMessage(phoneId, token, from, msg_body);
        } catch (error) {
          console.error("Error procesando mensaje:", error);
        }
      }
    }
    res.sendStatus(200);
  } else {
    res.sendStatus(404);
  }
});

exports.whatsappBot = functions.https.onRequest(app);

const BOOKING_TIMEZONE = "America/Caracas";
const BOOKING_SLOTS = [
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
];
const BOOKING_START_HOUR = 8;
const BOOKING_END_HOUR = 19;
const BOOKING_SERVICES = [
  "Sesión en Estudio",
  "Retrato Personal",
  "Editorial / Moda",
];

function formatHourSlot(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function parseBookingDuration(durationHours) {
  if (durationHours === undefined || durationHours === null) return 1;
  if (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 9) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona una cantidad válida de horas exactas (1 a 9 horas)."
    );
  }
  return durationHours;
}

function getBookingOccupiedHours(bookingData) {
  const occupied = new Set();
  if (!bookingData) return occupied;

  if (Array.isArray(bookingData.occupiedSlots) && bookingData.occupiedSlots.length) {
    bookingData.occupiedSlots.forEach((slot) => {
      if (typeof slot === "string" && /^\d{2}:00$/.test(slot)) {
        occupied.add(Number(slot.slice(0, 2)));
      }
    });
    if (occupied.size) return occupied;
  }

  if (typeof bookingData.time === "string" && /^\d{2}:\d{2}$/.test(bookingData.time)) {
    const [h, m] = bookingData.time.split(":").map(Number);
    const duration = Number.isInteger(bookingData.durationHours) && bookingData.durationHours > 0
      ? bookingData.durationHours
      : 1;
    const startHour = h;
    const endHour = m > 0 ? Math.min(BOOKING_END_HOUR, h + duration + 1) : Math.min(BOOKING_END_HOUR, h + duration);
    for (let hour = startHour; hour < endHour; hour++) {
      occupied.add(hour);
    }
  }
  return occupied;
}

function hasBookingHourConflict(docs, startHour, durationHours, excludeBookingId = null) {
  for (const doc of docs) {
    if (excludeBookingId && doc.id === excludeBookingId) continue;
    const data = doc.data();
    if (!["Pendiente", "Aceptada"].includes(data.status)) continue;
    const occupied = getBookingOccupiedHours(data);
    for (let offset = 0; offset < durationHours; offset++) {
      if (occupied.has(startHour + offset)) return true;
    }
  }
  return false;
}

function getCaracasDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BOOKING_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getCaracasTime() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: BOOKING_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.hour}:${values.minute}`;
}

function validateBookingDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona una fecha válida."
    );
  }

  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona una fecha válida."
    );
  }
  if (date < getCaracasDate()) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "La fecha seleccionada ya pasó."
    );
  }

  const weekday = parsed.getUTCDay();
  if (weekday === 0 || weekday === 6) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Las sesiones se agendan de lunes a viernes."
    );
  }
}

async function getBookingContext(context, data) {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "Inicia sesión para consultar la disponibilidad."
    );
  }
  if (context.auth.token.email_verified !== true) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Verifica tu correo antes de consultar la disponibilidad."
    );
  }

  if (!data || typeof data.photographerId !== "string" || !data.photographerId) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona un fotógrafo."
    );
  }
  const clientRef = db.collection("users").doc(context.auth.uid);
  const photographerRef = db.collection("users").doc(data.photographerId);
  const [clientDoc, photographerDoc] = await Promise.all([
    clientRef.get(),
    photographerRef.get(),
  ]);
  if (!clientDoc.exists || clientDoc.data().role !== "client") {
    throw new functions.https.HttpsError(
      "permission-denied",
      "Solo los clientes pueden reservar sesiones."
    );
  }
  if (!photographerDoc.exists || photographerDoc.data().role !== "photographer") {
    throw new functions.https.HttpsError(
      "not-found",
      "El fotógrafo seleccionado no está disponible."
    );
  }

  return {
    client: { uid: clientDoc.id, ...clientDoc.data() },
    photographer: { uid: photographerDoc.id, ...photographerDoc.data() },
  };
}

exports.getAvailableBookingSlots = functions.https.onCall(async (data, context) => {
  validateBookingDate(data && data.date);
  const durationHours = parseBookingDuration(data && data.durationHours);
  const { photographer } = await getBookingContext(context, data);
  const snapshot = await db.collection("bookings")
    .where("photographerId", "==", photographer.uid)
    .where("date", "==", data.date)
    .get();

  const bookedHours = new Set();
  snapshot.docs.forEach((doc) => {
    if (["Pendiente", "Aceptada"].includes(doc.data().status)) {
      getBookingOccupiedHours(doc.data()).forEach((hour) => bookedHours.add(hour));
    }
  });

  const today = getCaracasDate();
  const now = getCaracasTime();
  const availableSlots = BOOKING_SLOTS.filter((slot) => {
    const startHour = Number(slot.slice(0, 2));
    if (startHour < BOOKING_START_HOUR || startHour + durationHours > BOOKING_END_HOUR) {
      return false;
    }
    if (data.date === today && slot <= now) {
      return false;
    }
    for (let offset = 0; offset < durationHours; offset++) {
      if (bookedHours.has(startHour + offset)) return false;
    }
    return true;
  });

  return { availableSlots };
});

exports.createBooking = functions.https.onCall(async (data, context) => {
  validateBookingDate(data && data.date);
  const durationHours = parseBookingDuration(data && data.durationHours);
  if (!BOOKING_SLOTS.includes(data && data.time)) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona uno de los horarios disponibles."
    );
  }
  const startHour = Number(data.time.slice(0, 2));
  if (startHour + durationHours > BOOKING_END_HOUR) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "La duración seleccionada excede el horario laboral (hasta las 17:00)."
    );
  }
  if (data.date === getCaracasDate() && data.time <= getCaracasTime()) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Ese horario ya pasó. Elige uno posterior."
    );
  }
  if (!BOOKING_SERVICES.includes(data && data.service)) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona un servicio válido."
    );
  }

  const endTime = formatHourSlot(startHour + durationHours);
  const occupiedSlots = Array.from(
    { length: durationHours },
    (_, offset) => formatHourSlot(startHour + offset)
  );
  const durationLabel = `${durationHours} ${durationHours === 1 ? "hora" : "horas"}`;

  const { client, photographer } = await getBookingContext(context, data);
  const bookingRef = db.collection("bookings").doc();
  const clientNotificationRef = db.collection("notifications").doc();
  const photographerNotificationRef = db.collection("notifications").doc();

  await db.runTransaction(async (transaction) => {
    const sameDayBookings = await transaction.get(
      db.collection("bookings")
        .where("photographerId", "==", photographer.uid)
        .where("date", "==", data.date)
    );
    if (hasBookingHourConflict(sameDayBookings.docs, startHour, durationHours)) {
      throw new functions.https.HttpsError(
        "already-exists",
        "Ese bloque de horario acaba de ocuparse. Elige otro horario disponible."
      );
    }

    const now = admin.firestore.FieldValue.serverTimestamp();
    transaction.set(bookingRef, {
      clientId: client.uid,
      clientName: client.name,
      photographerId: photographer.uid,
      photographerName: photographer.name,
      service: data.service,
      date: data.date,
      time: data.time,
      endTime: endTime,
      durationHours: durationHours,
      occupiedSlots: occupiedSlots,
      status: "Aceptada",
      createdAt: now,
      timestamp: now,
    });
    transaction.set(
      db.collection("photographer_clients").doc(`${photographer.uid}_${client.uid}`),
      {
        photographerId: photographer.uid,
        clientId: client.uid,
        updatedAt: now,
      },
      { merge: true }
    );

    const notification = {
      type: "booking_confirmed",
      title: "Sesión confirmada",
      body: `${data.service} con ${photographer.name}, el ${data.date} de ${data.time} a ${endTime} (${durationLabel}).`,
      bookingId: bookingRef.id,
      createdAt: now,
      read: false,
    };
    transaction.set(clientNotificationRef, {
      ...notification,
      recipientId: client.uid,
    });
    transaction.set(photographerNotificationRef, {
      ...notification,
      title: "Nueva sesión confirmada",
      body: `${client.name} reservó ${data.service} para el ${data.date} de ${data.time} a ${endTime} (${durationLabel}).`,
      recipientId: photographer.uid,
    });
  });

  return { bookingId: bookingRef.id };
});

exports.updateBookingStatus = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "Inicia sesión para actualizar la reserva."
    );
  }
  if (
    !data ||
    typeof data.bookingId !== "string" ||
    !["Aceptada", "Rechazada"].includes(data.status)
  ) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "La reserva o el estado no son válidos."
    );
  }

  const [userDoc, bookingDoc] = await Promise.all([
    db.collection("users").doc(context.auth.uid).get(),
    db.collection("bookings").doc(data.bookingId).get(),
  ]);
  if (!userDoc.exists || !["admin", "photographer"].includes(userDoc.data().role)) {
    throw new functions.https.HttpsError(
      "permission-denied",
      "No tienes permiso para actualizar reservas."
    );
  }
  if (!bookingDoc.exists) {
    throw new functions.https.HttpsError("not-found", "No se encontró la reserva.");
  }

  const booking = bookingDoc.data();
  const isAdmin = userDoc.data().role === "admin";
  if (!isAdmin && booking.photographerId !== context.auth.uid) {
    throw new functions.https.HttpsError(
      "permission-denied",
      "Solo el fotógrafo asignado puede actualizar esta reserva."
    );
  }

  const bookingRef = bookingDoc.ref;
  const notificationRef = booking.clientId
    ? db.collection("notifications").doc()
    : null;
  const assignmentRef = booking.clientId && booking.photographerId
    ? db.collection("photographer_clients").doc(
      `${booking.photographerId}_${booking.clientId}`
    )
    : null;
  await db.runTransaction(async (transaction) => {
    const currentDoc = await transaction.get(bookingRef);
    if (!currentDoc.exists) {
      throw new functions.https.HttpsError("not-found", "No se encontró la reserva.");
    }

    let relatedBookings = null;
    if (data.status === "Aceptada" && currentDoc.data().status !== "Aceptada") {
      const currentBooking = currentDoc.data();
      if (currentBooking.photographerId && currentBooking.date && currentBooking.time) {
        const sameDay = await transaction.get(
          db.collection("bookings")
            .where("photographerId", "==", currentBooking.photographerId)
            .where("date", "==", currentBooking.date)
        );
        const startHour = Number(String(currentBooking.time).slice(0, 2));
        const duration = Number.isInteger(currentBooking.durationHours) && currentBooking.durationHours > 0
          ? currentBooking.durationHours
          : 1;
        if (hasBookingHourConflict(sameDay.docs, startHour, duration, bookingRef.id)) {
          throw new functions.https.HttpsError(
            "already-exists",
            "Ese horario ya está asignado a otra reserva."
          );
        }
      }
    } else if (data.status === "Rechazada" && assignmentRef) {
      relatedBookings = await transaction.get(
        db.collection("bookings")
          .where("photographerId", "==", booking.photographerId)
          .where("clientId", "==", booking.clientId)
      );
    }

    transaction.update(bookingRef, {
      status: data.status,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    if (assignmentRef && data.status === "Aceptada") {
      transaction.set(assignmentRef, {
        photographerId: booking.photographerId,
        clientId: booking.clientId,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } else if (assignmentRef && data.status === "Rechazada") {
      const hasOtherActiveBooking = relatedBookings.docs.some((doc) =>
        doc.id !== bookingRef.id &&
        ["Pendiente", "Aceptada"].includes(doc.data().status)
      );
      if (!hasOtherActiveBooking) transaction.delete(assignmentRef);
    }
    if (notificationRef && currentDoc.data().status !== data.status) {
      const accepted = data.status === "Aceptada";
      transaction.set(notificationRef, {
        recipientId: booking.clientId,
        type: "booking_status",
        title: accepted ? "Sesión confirmada" : "Actualización de tu reserva",
        body: accepted
          ? `Tu sesión con ${booking.photographerName || "tu fotógrafo"} para el ${booking.date} a las ${booking.time || ""} fue confirmada.`
          : `Tu solicitud de sesión para el ${booking.date} no pudo ser confirmada. Escríbenos para elegir otra fecha.`,
        bookingId: bookingRef.id,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        read: false,
      });
    }
  });
  return { status: data.status };
});

exports.notifyGalleryReady = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "Inicia sesión para enviar este aviso."
    );
  }
  const actorDoc = await db.collection("users").doc(context.auth.uid).get();
  if (
    !actorDoc.exists ||
    !["admin", "photographer"].includes(actorDoc.data().role)
  ) {
    throw new functions.https.HttpsError(
      "permission-denied",
      "No tienes permiso para actualizar galerías."
    );
  }
  if (!data || typeof data.clientUid !== "string" || !data.clientUid.trim()) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "Selecciona un cliente válido."
    );
  }

  const clientDoc = await db.collection("users").doc(data.clientUid).get();
  if (!clientDoc.exists || clientDoc.data().role !== "client") {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "No se encontró una cuenta de cliente para esta galería."
    );
  }
  if (actorDoc.data().role === "photographer") {
    const assignment = await db.collection("photographer_clients")
      .doc(`${context.auth.uid}_${data.clientUid}`)
      .get();
    if (!assignment.exists) {
      throw new functions.https.HttpsError(
        "permission-denied",
        "No tienes acceso a la galería de este cliente."
      );
    }
  }

  await db.collection("notifications").add({
    recipientId: data.clientUid,
    type: "gallery_ready",
    title: "Hay nuevas fotos en tu galería",
    body: "Ya puedes revisar las fotos de prueba y elegir tus favoritas desde tu panel.",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    read: false,
  });
  return { notified: 1 };
});

exports.setGalleryRelease = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "Inicia sesión para actualizar la entrega."
    );
  }
  const actorDoc = await db.collection("users").doc(context.auth.uid).get();
  if (!actorDoc.exists || actorDoc.data().role !== "admin") {
    throw new functions.https.HttpsError(
      "permission-denied",
      "Solo administración puede liberar las fotos finales."
    );
  }
  if (
    !data ||
    typeof data.clientUid !== "string" ||
    !data.clientUid.trim() ||
    typeof data.release !== "boolean"
  ) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "El cliente o el estado de entrega no son válidos."
    );
  }

  const clientDoc = await db.collection("users").doc(data.clientUid).get();
  if (!clientDoc.exists || clientDoc.data().role !== "client") {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "No se encontró una cuenta de cliente para esta galería."
    );
  }
  const galleryDoc = await db.collection("galleries").doc(data.clientUid).get();
  if (!galleryDoc.exists || !Array.isArray(galleryDoc.data().photos) || !galleryDoc.data().photos.length) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "La galería todavía no tiene fotos para entregar."
    );
  }
  await db.collection("favorites").doc(data.clientUid).set(
    {
      isReleased: data.release,
      clientUid: data.clientUid,
      clientName: clientDoc.data().name || "",
    },
    { merge: true }
  );
  if (data.release) {
    await db.collection("notifications").add({
      recipientId: data.clientUid,
      type: "gallery_released",
      title: "Tus fotos finales están listas",
      body: "La galería final fue liberada. Ya puedes ver y descargar tus fotos.",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      read: false,
    });
  }
  return { released: data.release };
});

exports.syncPhotographerProfile = functions.firestore
  .document("users/{userId}")
  .onWrite(async (change, context) => {
    const publicProfileRef = db.collection("photographer_profiles").doc(context.params.userId);
    if (!change.after.exists || change.after.data().role !== "photographer") {
      await publicProfileRef.delete();
      return null;
    }

    const profile = change.after.data();
    await publicProfileRef.set({
      name: profile.name || "Fotógrafo",
      style: profile.style || "",
      description: profile.description || "",
      avatarUrl: profile.avatarUrl || "",
      portfolio: Array.isArray(profile.portfolio) ? profile.portfolio : [],
      portfolioBlocks: Array.isArray(profile.portfolioBlocks) ? profile.portfolioBlocks : [],
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return null;
  });
