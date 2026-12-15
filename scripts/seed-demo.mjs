// Comptes de démonstration pour essayer l'application en local (environnement de DÉVELOPPEMENT uniquement).
//
//   npm run demo:seed     (API démarrée : npm run dev:api ; Mailpit : npm run infra:up)
//
// Crée (ou réutilise) trois comptes à l'e-mail vérifié, une conversation privée, un groupe et quelques
// messages. Idempotent : relancer le script ne crée pas de doublon.
const API = process.env.MAIN_VITE_API_URL ?? 'http://localhost:3000/api/v1';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const PASSWORD = 'Bureau-Demo-2026';

export const DEMO_ACCOUNTS = [
  { username: 'alice.demo', fullName: 'Alice Martin', email: 'alice.demo@example.com' },
  { username: 'bob.demo', fullName: 'Bob Durand', email: 'bob.demo@example.com' },
  { username: 'carol.demo', fullName: 'Carol Petit', email: 'carol.demo@example.com' },
];

async function api(method, path, body, token) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data };
}

async function verifyEmail(to) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/messages`)).json();
    const msg = list.messages.find((m) => m.To.some((t) => t.Address === to));
    if (msg) {
      const full = await (await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`)).json();
      const token = /verify-email\?token=([\w-]+)/.exec(full.Text)?.[1];
      if (token) return (await api('POST', '/auth/verify-email', { token })).status;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Aucun e-mail de vérification reçu pour ${to}`);
}

async function login(username) {
  const r = await api('POST', '/auth/login', {
    identifier: username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'Préparation démo',
      platform: 'win32',
      osVersion: '11',
      appVersion: '0.1.0',
    },
  });
  if (r.status !== 200) throw new Error(`Connexion impossible pour ${username} (${r.status})`);
  return r.data;
}

const users = {};
for (const a of DEMO_ACCOUNTS) {
  const reg = await api('POST', '/auth/register', { ...a, password: PASSWORD });
  if (reg.status === 201) {
    await verifyEmail(a.email);
    console.log(`Compte créé et vérifié : ${a.username}`);
  } else if (reg.status === 409) {
    console.log(`Compte existant : ${a.username}`);
  } else {
    throw new Error(`Inscription de ${a.username} : ${reg.status} ${JSON.stringify(reg.data)}`);
  }
  users[a.username] = await login(a.username);
}

const alice = users['alice.demo'];
const ids = Object.fromEntries(Object.entries(users).map(([u, s]) => [u, s.user.id]));
const convs = (await api('GET', '/conversations', undefined, alice.accessToken)).data.conversations;

if (!convs.some((c) => c.type === 'DIRECT')) {
  const direct = (
    await api('POST', '/conversations', { type: 'DIRECT', userId: ids['bob.demo'] }, alice.accessToken)
  ).data.conversation;
  for (const [who, body] of [
    ['alice.demo', 'Bonjour Bob, tu as reçu le compte rendu ?'],
    ['bob.demo', 'Oui, merci ! Je te rappelle cet après-midi.'],
  ]) {
    await api(
      'POST',
      `/conversations/${direct.id}/messages`,
      { clientMessageId: crypto.randomUUID(), body },
      users[who].accessToken,
    );
  }
  console.log('Conversation privée Alice ↔ Bob créée.');
}
if (!convs.some((c) => c.type === 'GROUP' && c.title === 'Équipe démo')) {
  const group = (
    await api(
      'POST',
      '/conversations',
      { type: 'GROUP', title: 'Équipe démo', memberIds: [ids['bob.demo'], ids['carol.demo']] },
      alice.accessToken,
    )
  ).data.conversation;
  await api(
    'POST',
    `/conversations/${group.id}/messages`,
    { clientMessageId: crypto.randomUUID(), body: 'Bienvenue dans le groupe de démonstration !' },
    alice.accessToken,
  );
  console.log('Groupe « Équipe démo » créé.');
}

// L'« appareil » de préparation est dissocié (sessions fermées) : il n'apparaît pas dans l'écran Appareils.
for (const s of Object.values(users)) await api('DELETE', `/devices/${s.deviceId}`, undefined, s.accessToken);
console.log(`\nComptes prêts. Mot de passe commun : ${PASSWORD}`);
