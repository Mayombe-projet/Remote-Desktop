// Configuration de l'installateur (electron-builder). Guide : docs/DEPLOYMENT.md, « Desktop ».
//
// Signature Windows (fortement recommandée, sinon SmartScreen avertit l'utilisateur) :
//  - certificat .pfx : variables CSC_LINK (chemin ou base64) et CSC_KEY_PASSWORD, lues par electron-builder ;
//  - WIN_PUBLISHER_NAME : nom exact du titulaire du certificat. Une fois renseigné, electron-updater
//    REFUSE toute mise à jour qui n'est pas signée par ce titulaire ;
//  - REQUIRE_SIGNING=1 : la construction échoue si l'application n'est pas signée (publication officielle).
//
// Mises à jour : MAIN_VITE_UPDATE_URL (adresse HTTPS du service « updates », lue à la compilation).

const publisherName = process.env.WIN_PUBLISHER_NAME?.trim();

/** @type {import('electron-builder').Configuration} */
module.exports = {
  // Identifiant conservé depuis « Bureau à Distance » : une installation existante est mise à jour sur
  // place (même entrée de désinstallation, mêmes notifications Windows) au lieu d'être doublée.
  appId: 'com.bureau-a-distance.desktop',
  productName: 'Mosika-Desk',
  copyright: 'Mosika-Desk',
  directories: { output: 'release/${version}', buildResources: 'build' },
  // Code compilé uniquement ; les dépendances d'exécution sont ajoutées par electron-builder.
  files: [
    'out/**/*',
    'package.json',
    '!node_modules/@nut-tree-fork/libnut-darwin/**',
    '!node_modules/@nut-tree-fork/libnut-linux/**',
  ],
  // Les modules natifs ne peuvent pas être chargés depuis l'archive asar.
  asarUnpack: ['**/*.node'],
  // libnut est livré précompilé (Node-API) : aucune recompilation, donc aucun outil C++ requis.
  npmRebuild: false,
  forceCodeSigning: process.env.REQUIRE_SIGNING === '1',
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.png',
    artifactName: 'Mosika-Desk-Setup-${version}.${ext}',
    ...(publisherName ? { signtoolOptions: { publisherName: [publisherName] } } : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    // Les données locales (session chiffrée, préférences, identifiant d'installation) sont conservées :
    // une réinstallation ou une mise à jour ne déconnecte pas l'utilisateur et garde ses réglages.
    deleteAppDataOnUninstall: false,
    shortcutName: 'Mosika-Desk',
  },
  publish: process.env.MAIN_VITE_UPDATE_URL
    ? [{ provider: 'generic', url: process.env.MAIN_VITE_UPDATE_URL }]
    : null,
};
