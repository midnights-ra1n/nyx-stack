// Shared by the bundled pages (settings, setup assistant, about): IPC, the French dictionary,
// translation, and the update check. Written in English; the dictionary is keyed by that text,
// as in web/src/ui/i18n.ts.
const { invoke } = window.__TAURI__.core

const FR = {
  "Hosts": "Hôtes",
  "Alerts": "Alertes",
  "Logs": "Journaux",
  "Status pages": "Pages de statut",
  "Charts": "Graphiques",
  "Storage": "Stockage",
  "Network map": "Carte réseau",
  "Planning": "Planning",
  "Journal": "Journal",
  "This layout is too large to save.": "Cette disposition est trop grande pour être enregistrée.",
  // Home page, sidebar and accounts
  "Saved.": "Enregistré.",
  "Sidebar width": "Largeur de la barre latérale",
  "Online": "En ligne",
  "Does not answer. Click to try again.": "Ne répond pas. Cliquez pour réessayer.",
  "Signed out. Click to sign in again.": "Déconnecté. Cliquez pour vous reconnecter.",
  "Server offline": "Serveur hors ligne",
  "The page opens by itself as soon as the server answers again. Check that it is running and that this computer can reach it (network, VPN).": "La page s'ouvrira d'elle-même dès que le serveur répondra. Vérifiez qu'il tourne et que cet ordinateur peut l'atteindre (réseau, VPN).",
  "Try again": "Réessayer",
  "Last try at {t}": "Dernier essai à {t}",
  "The monitor": "Le monitor",
  "The manager": "Le manager",
  "{name} does not answer": "{name} ne répond pas",
  "{name} does not answer at {address}.": "{name} ne répond pas à l'adresse {address}.",
  "{name}: {e}": "{name} : {e}",
  "Home": "Accueil",
  "Monitor": "Monitor",
  "Settings": "Réglages",
  "Pages": "Pages",
  "Refresh": "Actualiser",
  "{n} min ago": "il y a {n} min",
  "{n} h ago": "il y a {n} h",
  "Today": "Aujourd'hui",
  "Tomorrow": "Demain",
  "Late, {d}": "En retard, {d}",
  "See all": "Tout voir",
  "{name}: add its account in the settings to see it here.": "{name} : ajoutez son compte dans les réglages pour le voir ici.",
  "Open the settings": "Ouvrir les réglages",
  "{name} does not answer: {e}": "{name} ne répond pas : {e}",
  "No monitor set up: hosts, probes and alerts show here once it is.": "Aucun monitor configuré : hôtes, sondes et alertes s'afficheront ici une fois ajouté.",
  "Add it": "L'ajouter",
  "No manager set up: inventory, IP addresses and tasks show here once it is.": "Aucun manager configuré : inventaire, adresses IP et tâches s'afficheront ici une fois ajouté.",
  "Hosts online": "Hôtes en ligne",
  "{n} to update": "{n} à mettre à jour",
  "Open alerts": "Alertes ouvertes",
  "{n} critical alert": "{n} alerte critique",
  "{n} critical alerts": "{n} alertes critiques",
  "{n} security update": "{n} mise à jour de sécurité",
  "{n} conflict": "{n} conflit",
  "{n} intervention": "{n} intervention",
  "Certificate: {n} day left": "Certificat : {n} jour restant",
  "Probes up": "Sondes en ligne",
  "{p} over 7 days": "{p} sur 7 jours",
  "Containers": "Conteneurs",
  "CPU {c} · memory {m}": "CPU {c} · mémoire {m}",
  "No open alert.": "Aucune alerte ouverte.",
  "Offline": "Hors ligne",
  "{n} security updates": "{n} mises à jour de sécurité",
  "Restart needed": "Redémarrage nécessaire",
  "Hosts to watch": "Hôtes à surveiller",
  "Every host is fine.": "Tous les hôtes vont bien.",
  "Certificate: {n} days left": "Certificat : {n} jours restants",
  "Probes to look at": "Sondes à regarder",
  "Every probe answers.": "Toutes les sondes répondent.",
  "Inventory": "Inventaire",
  "{n} virtual": "{n} virtuels",
  "IP addresses": "Adresses IP",
  "{n} conflicts": "{n} conflits",
  "No conflict": "Aucun conflit",
  "Open tasks": "Tâches ouvertes",
  "{n} late": "{n} en retard",
  "{n} interventions": "{n} interventions",
  "To do": "À faire",
  "In progress": "En cours",
  "Nothing to do.": "Rien à faire.",
  "Addressing conflicts": "Conflits d'adressage",
  "No conflict found.": "Aucun conflit détecté.",
  "Done": "Terminé",
  "Failed": "Échec",
  "Planned": "Planifié",
  "Deployment": "Déploiement",
  "Deployments": "Déploiements",
  "No deployment.": "Aucun déploiement.",
  "Updated at {t}": "Mis à jour à {t}",
  "OK": "OK",
  "Warning": "Attention",
  "Critical": "Critique",
  "Fill in one of them, or both. The app signs in with these accounts, so the home page shows both servers and their pages open signed in.": "Renseignez l'un des deux, ou les deux. L'app se connecte avec ces comptes : l'accueil montre les deux serveurs et leurs pages s'ouvrent déjà connectées.",
  "Address": "Adresse",
  "Email": "E-mail",
  "Password": "Mot de passe",
  "A password is saved in the system keychain. Leave the field empty to keep it.": "Un mot de passe est enregistré dans le trousseau du système. Laissez le champ vide pour le garder.",
  "Passwords stay in the system keychain (Keychain, Credential Manager or Secret Service), never in a file. One account can serve both servers when they are linked.": "Les mots de passe restent dans le trousseau du système (Trousseau, Gestionnaire d'identification ou Secret Service), jamais dans un fichier. Un même compte peut servir aux deux serveurs quand ils sont reliés.",
  "{name}: enter the email of the account.": "{name} : saisissez l'e-mail du compte.",
  // Settings
  "Nyx settings": "Réglages de Nyx",
  "Monitoring and manager in one window": "Monitoring et manager dans une seule fenêtre",
  "Servers": "Serveurs",
  "Fill in one of them, or both. You then sign in inside the window, as in a browser.": "Renseignez l'un des deux, ou les deux. La connexion se fait ensuite dans la fenêtre, comme dans un navigateur.",
  "Monitor address": "Adresse du monitor",
  "Manager address": "Adresse du manager",
  "Notifications": "Notifications",
  "System notifications for the servers' events": "Notifications du système pour les événements des serveurs",
  "Show": "Afficher",
  "Every event": "Tous les événements",
  "Warnings and critical alerts": "Avertissements et alertes critiques",
  "Critical alerts only": "Alertes critiques seulement",
  "The server's rules and channels (mail, Discord, Ntfy…) do not change: this app also passes the events on to this computer. A click on a notification opens its page.": "Les règles et canaux du serveur (mail, Discord, Ntfy…) ne changent pas : cette app relaie en plus les événements à cet ordinateur. Un clic sur une notification ouvre sa page.",
  "System": "Système",
  "Language": "Langue",
  "Same as the system": "Celle du système",
  "Menus, notifications and the web interface use it. Changing it in the web interface changes it here too.": "Menus, notifications et interface web l'utilisent. La changer dans l'interface web la change aussi ici.",
  "Icon in the menu bar or the notification area": "Icône dans la barre des menus ou la zone de notification",
  "Monochrome": "Monochrome",
  "Title bar colour": "Couleur de la barre de titre",
  "Monochrome follows the light or dark theme of the system.": "Le monochrome suit le thème clair ou sombre du système.",
  "Start Nyx at login": "Lancer Nyx à l'ouverture de session",
  "When started at login, stay in the background (icon only)": "Au démarrage automatique, rester en arrière-plan (icône seule)",
  "Closing the window keeps Nyx running in the system tray": "Fermer la fenêtre garde Nyx actif dans la barre système",
  "Save": "Enregistrer",
  "Updates": "Mises à jour",
  "Installed version": "Version installée",
  "Channel": "Canal",
  "Stable": "Stable",
  "Beta: new features first": "Bêta : les nouveautés en premier",
  "Look for a new version once a day": "Chercher une nouvelle version une fois par jour",
  "Updates come from the project's GitHub releases, signed: an installer whose signature does not match is refused.": "Les mises à jour viennent des publications GitHub du projet, signées : un installateur dont la signature ne correspond pas est refusé.",
  "Check now": "Rechercher maintenant",
  "Install and restart": "Installer et redémarrer",
  "Looking for an update…": "Recherche d'une mise à jour…",
  "Nyx is up to date.": "Nyx est à jour.",
  "Nyx {v} is available.": "Nyx {v} est disponible.",
  "Installing…": "Installation…",
  "No update could be read: {e}": "Impossible de lire les mises à jour : {e}",
  // Setup assistant
  "Welcome to Nyx": "Bienvenue dans Nyx",
  "Four short steps. Everything can be changed later in the settings.": "Quatre petites étapes. Tout se change ensuite dans les réglages.",
  "Setup steps": "Étapes de la configuration",
  "Previous": "Précédent",
  "Next": "Suivant",
  "Finish": "Terminer",
  "Step {n} of {total}": "Étape {n} sur {total}",
  // About
  "About Nyx": "À propos de Nyx",
  "Monitoring and manager for the homelab": "Monitoring et manager pour le homelab",
  "Version {v}": "Version {v}",
  "Beta channel": "Canal bêta",
  "Stable channel": "Canal stable",
  "Monitoring": "Monitoring",
  "Manager": "Manager",
  "Not set": "Non configuré",
  "Signed out": "Déconnecté",
  "Unreachable": "Injoignable",
  "A server runs another version than this app ({v}). Update one or the other if a page looks incomplete.": "Un serveur n'a pas la même version que l'app ({v}). Mettez à jour l'un ou l'autre si une page semble incomplète.",
  "This app": "Cette app",
  "Copy the details": "Copier les informations",
  "Copied": "Copié",
  "Check for updates": "Rechercher des mises à jour",
  "Source code": "Code source",
  "Documentation": "Documentation",
  "What's new": "Nouveautés",
  "Report a problem": "Signaler un problème",
  "Licence": "Licence",
  "Third-party components": "Composants tiers",
  "Free software under the GPL-3.0-or-later licence.": "Logiciel libre, sous licence GPL-3.0-or-later.",
  "No telemetry, no account, no third-party service: Nyx talks to your servers, and to GitHub for its updates.": "Aucune télémétrie, aucun compte, aucun service tiers : Nyx parle à vos serveurs, et à GitHub pour ses mises à jour.",
}

// No browser context menu (Reload, Inspect Element…) outside the fields, which keep Copy and Paste.
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("input, textarea")) e.preventDefault()
})

let ui = "en"
const say = (text, vars = {}) => ((ui === "fr" && FR[text]) || text).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m)

/** `data-t` keeps the English text, so a page can switch either way without a reload. */
function translate(lang) {
  ui = lang
  document.documentElement.lang = lang
  for (const el of document.querySelectorAll("[data-t]")) {
    el.dataset.t ||= el.textContent.trim()
    el.textContent = say(el.dataset.t)
  }
  for (const el of document.querySelectorAll("[data-t-label]")) el.setAttribute("aria-label", say(el.dataset.tLabel))
}

/** The update check of the settings and the about window, shown in `status`. */
async function checkUpdate(status, install) {
  const show = (text) => { status.textContent = text; status.hidden = false }
  show(say("Looking for an update…"))
  install.hidden = true
  try {
    const found = await invoke("check_update")
    show(found ? say("Nyx {v} is available.", { v: found.version }) : say("Nyx is up to date."))
    install.hidden = !found
  } catch (err) {
    show(say("No update could be read: {e}", { e: String(err) }))
  }
  install.onclick = async () => {
    install.disabled = true
    show(say("Installing…"))
    try {
      await invoke("install_update")
    } catch (err) {
      show(String(err))
      install.disabled = false
    }
  }
}

/** The intro plays once, when the page shows, and the classes go so nothing replays it. */
function intro() {
  document.body.classList.add("ready", "intro")
  setTimeout(() => document.body.classList.remove("intro"), 2000)
}
