//! Notifications in the language of their channel. Events are recorded in English, from
//! the patterns below; a channel in another language finds the pattern a text was built
//! from and fills its translation. Text that matches none stays as it is.

/// English pattern, French text. Most specific first: the first match wins.
const FR: &[(&str, &str)] = &[
    ("Back to normal: {msg}", "Rétabli : {msg}"),
    ("Resolved: {msg}", "Résolu : {msg}"),
    ("Taken care of: {msg}", "Pris en charge : {msg}"),
    ("Open for {d}, and nobody takes care of it.", "Ouverte depuis {d}, et personne ne s'en occupe."),
    ("By {who}: {note}", "Par {who} : {note}"),
    ("By {who}.", "Par {who}."),
    // The weekly and monthly reports, one line each.
    ("Weekly report: {p}% available, incidents: {n}", "Rapport de la semaine : disponible à {p} %, incidents : {n}"),
    ("Monthly report: {p}% available, incidents: {n}", "Rapport du mois : disponible à {p} %, incidents : {n}"),
    ("The week before: {p}% available, incidents: {n}", "La semaine d'avant : disponible à {p} %, incidents : {n}"),
    ("The month before: {p}% available, incidents: {n}", "Le mois d'avant : disponible à {p} %, incidents : {n}"),
    ("Longest incident: {msg}", "Incident le plus long : {msg}"),
    ("{msg} for {n} minutes", "{msg} depuis {n} minutes"),
    // What happened, under the title.
    ("Lasted {d}.", "A duré {d}."),
    ("{n} days", "{n} jours"),
    ("less than a minute", "moins d'une minute"),
    ("Warning from {p}%, critical from {c}%.", "Attention à partir de {p} %, critique à partir de {c} %."),
    ("Warning from {t} °C, critical from {c} °C.", "Attention à partir de {t} °C, critique à partir de {c} °C."),
    ("Warning under {p}%, critical under {c}%.", "Attention sous {p} %, critique sous {c} %."),
    ("Warning from {p} MB/s, critical from {c} MB/s.", "Attention à partir de {p} Mo/s, critique à partir de {c} Mo/s."),
    ("Warning from {p}, critical from {c}.", "Attention à partir de {p}, critique à partir de {c}."),
    ("No report from its agent since {time}. It runs: {guests}.", "Aucun rapport de son agent depuis {time}. Il héberge : {guests}."),
    ("No report from its agent since {time}.", "Aucun rapport de son agent depuis {time}."),
    ("A kernel or system library update waits for a restart.", "Une mise à jour du noyau ou d'une bibliothèque système attend un redémarrage."),
    ("Its logs: journalctl -u {name}", "Ses journaux : journalctl -u {name}"),
    ("Its logs: docker logs {name}", "Ses journaux : docker logs {name}"),
    ("Back up its data and plan to replace it.", "Sauvegardez ses données et prévoyez son remplacement."),
    ("The disk is wearing out: keep an eye on it.", "Le disque s'use : surveillez-le."),
    ("The tunnel carries no traffic.", "Le tunnel ne fait plus passer de trafic."),
    ("Renew it before it expires.", "Renouvelez-le avant son expiration."),
    ("Target: {target}", "Cible : {target}"),
    ("Behind it: {names}", "Derrière : {names}"),
    ("Runbook: {title}", "Procédure : {title}"),
    ("Due on {date}.", "Échéance le {date}."),
    ("Planned for {date}.", "Prévu le {date}."),
    ("To decide by {date}.", "À décider avant le {date}."),
    ("Ends on {date}.", "Se termine le {date}."),
    ("Ended on {date}.", "Terminé le {date}."),
    ("New device on {name}: {ip}", "Nouvel appareil sur {name} : {ip}"),
    ("It got a DHCP lease: {names}", "Il a obtenu un bail DHCP : {names}"),
    ("The IPAM does not know it. Its MAC address: {mac}", "L'IPAM ne le connaît pas. Son adresse MAC : {mac}"),
    ("The IPAM does not know it.", "L'IPAM ne le connaît pas."),
    ("Automatic backup of the {role} failed", "La sauvegarde automatique du {role} a échoué"),
    ("{host} is not responding", "{host} ne répond plus"),
    ("Cluster node {host} is not calling", "Le nœud {host} du cluster n'appelle plus"),
    ("Silent since {time}. Its site may have lost its internet connection: the probes it last saw up, and the hosts tagged {name}, wait for it instead of alerting.", "Silencieux depuis {time}. Son site a peut-être perdu sa connexion internet : les sondes qu'il voyait en ligne et les hôtes portant l'étiquette {name} l'attendent au lieu d'alerter."),
    ("The primary monitor is out of reach: {host} stands in for it", "Le monitor primaire est injoignable : {host} prend le relais"),
    ("Since {time}. Agents that cannot reach the primary report here, and what is recorded goes back to it once it answers.", "Depuis {time}. Les agents qui n'atteignent plus le primaire envoient leurs rapports ici, et ce qui est enregistré lui revient dès qu'il répond."),
    ("{host}: {n} updates available", "{host} : {n} mises à jour disponibles"),
    ("{n} security updates", "{n} mises à jour de sécurité"),
    ("No security update among them.", "Aucune mise à jour de sécurité parmi elles."),
    ("{host}: {n} container images to update", "{host} : {n} images de conteneurs à mettre à jour"),
    ("{host}: fullest disk full in {n} days", "{host} : disque le plus rempli plein dans {n} jours"),
    ("At the pace of the last week.", "Au rythme de la dernière semaine."),
    ("{host}: pool {name}, {reason}", "{host} : pool {name}, {reason}"),
    ("degraded, a disk failed or went missing", "dégradé, un disque est en panne ou absent"),
    ("stopped, its data cannot be reached", "arrêté, ses données sont inaccessibles"),
    ("some of its data is damaged", "une partie de ses données est endommagée"),
    ("a disk made errors", "un disque a fait des erreurs"),
    ("a disk failed, a spare took over", "un disque est en panne, un disque de secours a pris le relais"),
    ("rebuilding after a disk was lost", "reconstruction après la perte d'un disque"),
    ("Check its disks: another failure could lose its data.", "Vérifiez ses disques : une autre panne pourrait faire perdre ses données."),
    ("{host}: UPS {name} runs on battery", "{host} : l'onduleur {name} est sur batterie"),
    ("{host}: UPS {name} has a low battery", "{host} : l'onduleur {name} a une batterie faible"),
    ("{host}: UPS {name} needs a new battery", "{host} : l'onduleur {name} a besoin d'une batterie neuve"),
    ("UPS {name} runs on battery", "L'onduleur {name} est sur batterie"),
    ("UPS {name} has a low battery", "L'onduleur {name} a une batterie faible"),
    ("UPS {name} needs a new battery", "L'onduleur {name} a besoin d'une batterie neuve"),
    ("UPS {name} is running out: shutting down {hosts}", "L'onduleur {name} est presque vide : arrêt de {hosts}"),
    ("UPS {name} is running out: {hosts} did not shut down", "L'onduleur {name} est presque vide : {hosts} ne s'arrête pas"),
    ("UPS {name} does not answer", "L'onduleur {name} ne répond pas"),
    ("Battery at {p}%, {n} min left.", "Batterie à {p} %, {n} min restantes."),
    ("Battery at {p}%.", "Batterie à {p} %."),
    ("no call for {d}", "aucun appel depuis {d}"),
    ("the job said it failed", "la tâche a signalé un échec"),
    ("{host}: memory at {p}%", "{host} : mémoire à {p} %"),
    ("{host}: CPU at {p}%", "{host} : CPU à {p} %"),
    ("{host}: CPU waiting for disks at {p}%", "{host} : CPU en attente des disques à {p} %"),
    ("{host}: CPU taken by the hypervisor at {p}%", "{host} : CPU pris par l'hyperviseur à {p} %"),
    ("{host}: {mount} inodes at {p}%", "{host} : inodes de {mount} à {p} %"),
    ("{host}: network at {p} MB/s", "{host} : réseau à {p} Mo/s"),
    ("{host}: load over {n} min at {p}", "{host} : charge sur {n} min à {p}"),
    ("{host}: GPU at {p}%", "{host} : GPU à {p} %"),
    ("{host}: battery at {p}%", "{host} : batterie à {p} %"),
    ("{host}: UPS {name} charged at {p}%", "{host} : onduleur {name} chargé à {p} %"),
    ("{host}: swap at {p}%", "{host} : swap à {p} %"),
    ("{host}: restart required", "{host} : redémarrage requis"),
    ("{host}: VPN {iface} ({kind}) is down", "{host} : VPN {iface} ({kind}) coupé"),
    ("{host}: container {name} uses {p}% of its memory limit", "{host} : le conteneur {name} utilise {p} % de sa limite mémoire"),
    ("{host}: container {name} {what}", "{host} : le conteneur {name} {what}"),
    ("keeps restarting", "redémarre en boucle"),
    ("is unhealthy", "est en mauvaise santé"),
    ("stopped with an error", "s'est arrêté sur une erreur"),
    ("{host}: service {name} failed ({result})", "{host} : le service {name} a échoué ({result})"),
    ("{name}: certificate expires in {days} days", "{name} : le certificat expire dans {days} jours"),
    ("{name} is down: {msg}", "{name} est hors service : {msg}"),
    ("{host}: temperature at {t} °C", "{host} : température à {t} °C"),
    ("{host}: {t} °C", "{host} : {t} °C"),
    ("{host}: {mount} {p}% full", "{host} : {mount} rempli à {p} %"),
    ("{host}: {mount} at {p}%", "{host} : {mount} à {p} %"),
    ("{n} bad sectors", "{n} secteurs défectueux"),
    ("{n}% life left", "{n} % de vie restante"),
    ("SMART self-assessment failed", "échec de l'auto-diagnostic SMART"),
    ("NVMe critical warning {n}", "alerte critique NVMe {n}"),
    ("EDF Tempo tomorrow: {color}", "EDF Tempo demain : {color}"),
    ("🔵 Blue", "🔵 Bleu"),
    ("⚪️ White", "⚪️ Blanc"),
    ("🔴 Red", "🔴 Rouge"),
    ("Days left: {blue} blue, {white} white, {red} red", "Jours restants : {blue} bleus, {white} blancs, {red} rouges"),
    ("Task due: {title}", "Tâche à faire : {title}"),
    ("Deployment planned: {name}", "Déploiement prévu : {name}"),
    ("Intervention planned: {name}", "Intervention prévue : {name}"),
    ("Decision to take: {title}", "Décision à prendre : {title}"),
    ("Expires soon: {name}", "Expire bientôt : {name}"),
    ("Expired: {name}", "Expiré : {name}"),
    ("Restore test due: {name}", "Test de restauration à faire : {name}"),
    ("Last tested on {date}", "Dernier test le {date}"),
    ("Never tested", "Jamais testée"),
    ("no answer from the agent", "pas de réponse de l'agent"),
    // Loose shapes last: they would take the ones above.
    ("{name}: {label} is {value}", "{name} : {label} = {value}"),
    // SMART: the device, then the agent's reason.
    ("{host}: disk {device}, {reason}", "{host} : disque {device}, {reason}"),
    ("{host}: {device} {reason}", "{host} : {device} {reason}"),
];

/// Parts that are text of their own, translated in turn. Every other part is a name.
const NESTED: [&str; 5] = ["msg", "reason", "what", "color", "d"];
/// Parts that are numbers, so that "{n} bad sectors" does not take a whole title.
const NUMBERS: [&str; 4] = ["n", "p", "t", "days"];

pub const LANGS: [&str; 2] = ["en", "fr"];

pub fn tr(lang: &str, text: &str) -> String {
    let table = match lang {
        "fr" => FR,
        _ => return text.to_string(),
    };
    // Each line of a longer text was built on its own.
    if text.contains('\n') {
        return text.split('\n').map(|l| tr(lang, l)).collect::<Vec<_>>().join("\n");
    }
    for (from, to) in table {
        if let Some(parts) = parts(from, text) {
            let mut out = to.to_string();
            for (name, value) in parts {
                let value = if NESTED.contains(&name) { tr(lang, value) } else { value.to_string() };
                out = out.replace(&format!("{{{name}}}"), &value);
            }
            return out;
        }
    }
    text.to_string()
}

/// `(name, value)` of each `{name}` of `pattern`, when `text` was built from it.
fn parts<'a>(pattern: &'a str, text: &'a str) -> Option<Vec<(&'a str, &'a str)>> {
    let mut segs = pattern.split('{').peekable();
    let mut rest = text.strip_prefix(segs.next()?)?;
    let mut out = vec![];
    while let Some(seg) = segs.next() {
        let (name, lit) = seg.split_once('}')?;
        let value = if segs.peek().is_none() {
            std::mem::take(&mut rest).strip_suffix(lit)?
        } else {
            let at = rest.find(lit).filter(|_| !lit.is_empty())?;
            let value = &rest[..at];
            rest = &rest[at + lit.len()..];
            value
        };
        if value.is_empty() || (NUMBERS.contains(&name) && !value.chars().all(|c| c.is_ascii_digit() || c == '.' || c == '-')) {
            return None;
        }
        out.push((name, value));
    }
    rest.is_empty().then_some(out)
}

/// Words of the message itself, around the events.
pub fn word(lang: &str, key: &str) -> &'static str {
    let fr = lang == "fr";
    match key {
        "state" => if fr { "État" } else { "State" },
        "update" => if fr { "Mises à jour" } else { "Updates" },
        "smart" => "SMART",
        "temperature" => if fr { "Température" } else { "Temperature" },
        "task" => if fr { "Tâches" } else { "Tasks" },
        "tempo" => "EDF Tempo",
        "pipeline" => "Pipelines",
        "report" => if fr { "Rapports" } else { "Reports" },
        "crit" => if fr { "Critique" } else { "Critical" },
        "warn" => if fr { "Attention" } else { "Warning" },
        "ok" => if fr { "Résolu" } else { "Resolved" },
        _ => "Info",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_pattern_and_translates_nested_text_only() {
        assert_eq!(tr("fr", "nas-01: /dev/sdb 8 bad sectors"), "nas-01 : /dev/sdb 8 secteurs défectueux");
        assert_eq!(tr("fr", "Resolved: web: container nginx keeps restarting"), "Résolu : web : le conteneur nginx redémarre en boucle");
        assert_eq!(tr("fr", "web: memory at 91%"), "web : mémoire à 91 %");
        assert_eq!(tr("fr", "web: CPU at 97% for 5 minutes"), "web : CPU à 97 % depuis 5 minutes");
        assert_eq!(tr("fr", "Back to normal: web: load over 5 min at 12.5 for 10 minutes"), "Rétabli : web : charge sur 5 min à 12.5 depuis 10 minutes");
        assert_eq!(tr("fr", "web: /srv inodes at 91%"), "web : inodes de /srv à 91 %");
        assert_eq!(tr("fr", "web: restart required"), "web : redémarrage requis");
        assert_eq!(tr("fr", "nas: /srv/data at 87%"), "nas : /srv/data à 87 %");
        assert_eq!(tr("fr", "docker-01: 12 updates available"), "docker-01 : 12 mises à jour disponibles");
        assert_eq!(tr("fr", "EDF Tempo tomorrow: 🔴 Red"), "EDF Tempo demain : 🔴 Rouge");
        // A host called like a word of the table keeps its name.
        assert_eq!(tr("fr", "Blue is not responding"), "Blue ne répond plus");
    }

    #[test]
    fn titles_and_descriptions_of_alerts() {
        assert_eq!(tr("fr", "Back to normal: nas: /srv/data 91% full"), "Rétabli : nas : /srv/data rempli à 91 %");
        assert_eq!(tr("fr", "Lasted 3 days."), "A duré 3 jours.");
        assert_eq!(tr("fr", "Lasted 2 h 05 min."), "A duré 2 h 05 min.");
        assert_eq!(tr("fr", "nas-01: disk /dev/sdb, 8 bad sectors"), "nas-01 : disque /dev/sdb, 8 secteurs défectueux");
        assert_eq!(tr("fr", "pve: temperature at 84 °C"), "pve : température à 84 °C");
        assert_eq!(tr("fr", "Warning from 80%, critical from 95%."), "Attention à partir de 80 %, critique à partir de 95 %.");
        assert_eq!(tr("fr", "Warning from 10, critical from 20.5."), "Attention à partir de 10, critique à partir de 20.5.");
        assert_eq!(tr("fr", "No report from its agent since 14:02."), "Aucun rapport de son agent depuis 14:02.");
        assert_eq!(tr("fr", "No report from its agent since 14:02. It runs: db, web."), "Aucun rapport de son agent depuis 14:02. Il héberge : db, web.");
        assert_eq!(tr("fr", "pve: fullest disk full in 6 days"), "pve : disque le plus rempli plein dans 6 jours");
        assert_eq!(tr("fr", "Nightly backup is down: no call for 2 days"), "Nightly backup est hors service : aucun appel depuis 2 jours");
    }

    #[test]
    fn unknown_text_and_english_stay_as_they_are() {
        assert_eq!(tr("fr", "Something new"), "Something new");
        assert_eq!(tr("en", "web: memory at 91%"), "web: memory at 91%");
        assert_eq!(parts("{a}: {b}", "x: "), None);
        assert_eq!(parts("a {b} c", "a x c d"), None);
    }
}
