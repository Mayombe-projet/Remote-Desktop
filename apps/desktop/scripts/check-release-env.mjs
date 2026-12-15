// Garde-fou avant une publication : une version distribuée doit viser des adresses HTTPS.
// RELEASE_ALLOW_LOCAL=1 autorise des adresses de boucle locale (essai de publication sur le poste).
const allowLocal = process.env.RELEASE_ALLOW_LOCAL === '1';
const problems = [];

function check(name) {
  const raw = process.env[name];
  if (!raw) return problems.push(`${name} n'est pas défini`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    return problems.push(`${name} n'est pas une URL valide`);
  }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(allowLocal && local))
    problems.push(`${name} doit être en HTTPS (${raw})`);
}

check('MAIN_VITE_API_URL');
check('MAIN_VITE_UPDATE_URL');
if (process.env.REQUIRE_SIGNING === '1' && !process.env.WIN_PUBLISHER_NAME)
  problems.push('REQUIRE_SIGNING=1 exige WIN_PUBLISHER_NAME (titulaire du certificat)');

if (problems.length > 0) {
  console.error(`Publication refusée :\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.info('Configuration de publication valide.');
