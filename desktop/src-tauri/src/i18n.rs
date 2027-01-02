//! The app's languages: the same ones as the web interface and the notification channels.
//!
//! Menus, tray and errors are keyed by their English text, which stays the fallback, as in
//! `web/src/ui/i18n.ts`. Notification texts go through the server's own translation table,
//! compiled in from `nyx-srv`, so a notification reads exactly like the same event in a mail.

#[allow(dead_code)]
#[path = "../../../crates/nyx-srv/src/lang.rs"]
mod server;

pub use server::{tr as event, LANGS};

/// `auto` follows the system, as the web interface follows the browser.
pub fn resolve(setting: &str) -> &'static str {
    if let Some(l) = LANGS.iter().find(|l| **l == setting) {
        return l;
    }
    match sys_locale::get_locale() {
        Some(l) if l.to_lowercase().starts_with("fr") => "fr",
        _ => "en",
    }
}

const FR: &[(&str, &str)] = &[
    ("Settings…", "Réglages…"),
    ("Quit Nyx", "Quitter Nyx"),
    ("Edit", "Édition"),
    ("View", "Affichage"),
    ("Reload", "Recharger"),
    ("Full screen", "Plein écran"),
    ("Window", "Fenêtre"),
    ("Minimize", "Réduire"),
    ("Close window", "Fermer la fenêtre"),
    ("Help", "Aide"),
    ("Nyx documentation", "Documentation de Nyx"),
    ("Report a problem", "Signaler un problème"),
    ("Open Nyx", "Ouvrir Nyx"),
    ("Open", "Ouvrir"),
    ("Nyx settings", "Réglages de Nyx"),
    ("Nyx: {n} new events", "Nyx : {n} nouveaux événements"),
    ("Invalid address: {raw}. Example: http://192.168.1.10:8081", "Adresse invalide : {raw}. Exemple : http://192.168.1.10:8081"),
    ("Enter the address of the monitor, the manager, or both.", "Indiquez l'adresse du monitor, du manager, ou des deux."),
    ("Start at login: {e}", "Démarrage automatique : {e}"),
    ("Cannot save: {e}", "Impossible d'enregistrer : {e}"),
    ("Configuration folder not found.", "Dossier de configuration introuvable."),
    ("Check for updates…", "Rechercher des mises à jour…"),
    ("Nyx {v} is available", "Nyx {v} est disponible"),
    ("Click to install it.", "Cliquez pour l'installer."),
    ("About Nyx", "À propos de Nyx"),
    ("Setup assistant…", "Assistant de configuration…"),
    ("Back", "Précédent"),
    ("Forward", "Suivant"),
    ("Zoom in", "Zoom avant"),
    ("Zoom out", "Zoom arrière"),
    ("Actual size", "Taille réelle"),
    ("Open in the browser", "Ouvrir dans le navigateur"),
    ("Maximize", "Agrandir"),
    ("Always on top", "Toujours au premier plan"),
    ("What's new", "Nouveautés"),
    ("Nyx on GitHub", "Nyx sur GitHub"),
    ("Show the settings folder", "Afficher le dossier des réglages"),
    ("Overview", "Vue d'ensemble"),
    ("Hosts", "Hôtes"),
    ("Add a host…", "Ajouter un hôte…"),
    ("Containers", "Conteneurs"),
    ("Charts", "Graphiques"),
    ("Map", "Carte"),
    ("Storage", "Stockage"),
    ("Alerts", "Alertes"),
    ("Updates", "Mises à jour"),
    ("Logs", "Journaux"),
    ("Status pages", "Pages de statut"),
    ("Monitoring settings", "Réglages du monitoring"),
    ("Inventory", "Inventaire"),
    ("Virtual machines and containers", "Machines virtuelles et conteneurs"),
    ("Places and racks", "Lieux et baies"),
    ("IP addresses", "Adresses IP"),
    ("Network map", "Carte réseau"),
    ("Tasks and deployments", "Tâches et déploiements"),
    ("Manager settings", "Réglages du manager"),
    ("Power use", "Consommation"),
    ("Costs", "Coûts"),
    ("Backups", "Sauvegardes"),
    ("Work", "Travaux"),
    ("Gantt", "Gantt"),
    ("Calendar", "Calendrier"),
    ("Runbooks", "Procédures"),
    ("Home", "Accueil"),
    ("Show or hide the sidebar", "Afficher ou masquer la barre latérale"),
    ("Wrong email or password.", "E-mail ou mot de passe incorrect."),
    ("Too many attempts: wait a minute.", "Trop de tentatives : patientez une minute."),
    ("The server does not answer: {e}", "Le serveur ne répond pas : {e}"),
    ("Keychain: {e}", "Trousseau : {e}"),
    ("No account saved.", "Aucun compte enregistré."),
    ("This layout is too large to save.", "Cette disposition est trop grande pour être enregistrée."),
    ("This account asks for a code: save one without, such as a read-only account.", "Ce compte demande un code : enregistrez-en un sans code, par exemple un compte en lecture seule."),
    ("The saved password is refused: update it in the settings.", "Le mot de passe enregistré est refusé : mettez-le à jour dans les réglages."),
    ("The password is no longer in the keychain: enter it again in the settings.", "Le mot de passe n'est plus dans le trousseau : saisissez-le à nouveau dans les réglages."),
    ("Access to the keychain was refused.", "L'accès au trousseau a été refusé."),
    ("The keychain is locked.", "Le trousseau est verrouillé."),
    ("No keychain on this system: install GNOME Keyring or KWallet.", "Aucun trousseau sur ce système : installez GNOME Keyring ou KWallet."),
    ("The keychain is locked or unavailable.", "Le trousseau est verrouillé ou indisponible."),
];

pub fn t(lang: &str, key: &'static str) -> &'static str {
    match lang {
        "fr" => FR.iter().find(|(k, _)| *k == key).map_or(key, |(_, v)| v),
        _ => key,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_fall_back_to_english_and_events_use_the_server_table() {
        assert_eq!(t("fr", "Reload"), "Recharger");
        assert_eq!(t("en", "Reload"), "Reload");
        assert_eq!(t("fr", "not a key"), "not a key");
        assert_eq!(event("fr", "web: memory at 91%"), "web : mémoire à 91 %");
        assert_eq!(resolve("en"), "en");
        assert_eq!(resolve("fr"), "fr");
        assert!(LANGS.contains(&resolve("auto")));
    }

    #[test]
    fn every_french_key_is_unique() {
        let mut keys: Vec<_> = FR.iter().map(|(k, _)| k).collect();
        keys.sort();
        keys.dedup();
        assert_eq!(keys.len(), FR.len());
    }
}
