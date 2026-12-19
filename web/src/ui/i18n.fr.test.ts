import { beforeAll, describe, expect, it, vi } from "vitest"

let tn: (text: string) => string
beforeAll(async () => {
  vi.stubGlobal("localStorage", { getItem: () => "fr", setItem: () => {} })
  tn = (await import("./i18n")).tn
})

describe("text built by the server, in French", () => {
  it("finds the key a text was built from and translates its nested parts", () => {
    expect(tn("nas-01: /dev/sdb 8 bad sectors")).toBe("nas-01 : /dev/sdb 8 secteurs défectueux")
    expect(tn("Resolved: web: container nginx keeps restarting")).toBe("Résolu : web : le conteneur nginx redémarre en boucle")
    expect(tn("nas: /srv/data at 87%")).toBe("nas : /srv/data à 87 %")
    expect(tn("Back to normal: nas: /srv/data 91% full")).toBe("Rétabli : nas : /srv/data rempli à 91 %")
    expect(tn("nas-01: disk /dev/sdb, 8 bad sectors")).toBe("nas-01 : disque /dev/sdb, 8 secteurs défectueux")
    expect(tn("Lasted 3 days.")).toBe("A duré 3 jours.")
    expect(tn("web: CPU at 97% for 5 minutes")).toBe("web : CPU à 97 % depuis 5 minutes")
    expect(tn("web: load over 5 min at 12.5 for 10 minutes")).toBe("web : charge sur 5 min à 12.5 depuis 10 minutes")
    expect(tn("SMART /dev/sdb: 8 bad sectors")).toBe("SMART /dev/sdb : 8 secteurs défectueux")
  })
  it("keeps names, and text no key fits, as they are", () => {
    expect(tn("Blue is not responding")).toBe("Blue ne répond plus")
    expect(tn("connection refused")).toBe("connection refused")
  })
})

describe("update steps, in French", () => {
  it("translates the steps update.sh writes, and the step a failure names", () => {
    expect(tn("Saving the database of nyx-monitor to /var/backups/nyx/nyx-monitor-1.0.0-1-20261127-100000.tar.gz")).toBe("Sauvegarde de la base de données de nyx-monitor dans /var/backups/nyx/nyx-monitor-1.0.0-1-20261127-100000.tar.gz")
    expect(tn("Failed: Installing the packages. Details: journalctl -u nyx-update")).toBe("Échec : Installation des paquets. Détails : journalctl -u nyx-update")
    expect(tn("Not enough free space in /var/backups/nyx: 412 MB needed to save the databases")).toBe("Espace libre insuffisant dans /var/backups/nyx : 412 Mo nécessaires pour sauvegarder les bases de données")
  })
})

describe("Docker states, in French", () => {
  it("translates the state and the duration in it", () => {
    expect(tn("Up 4 days")).toBe("Actif depuis 4 jours")
    expect(tn("Up About an hour (healthy)")).toBe("Actif depuis environ une heure (sain)")
    expect(tn("Exited (137) 5 minutes ago")).toBe("Arrêté (137) il y a 5 minutes")
  })
})
