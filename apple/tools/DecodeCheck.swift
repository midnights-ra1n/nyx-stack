// Decodes representative payloads of the Nyx API with the app's models, so that a
// renamed field is caught without a server. Run: apple/tools/check-decode.sh
import Foundation

@main
struct DecodeCheck {
    static func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T? {
        do { return try NyxClient.decoder.decode(T.self, from: Data(json.utf8)) }
        catch { print("FAIL \(type): \(error)"); failures += 1; return nil }
    }

    static func expect(_ condition: Bool, _ message: String) {
        if condition { print("ok   \(message)") } else { print("FAIL \(message)"); failures += 1 }
    }

    nonisolated(unsafe) static var failures = 0

    static func main() {
        let hostJSON = """
        {"id":"h1","name":"pve-01","kind":"proxmox","parent":"","vmid":0,"guest_vmid":0,
         "hostname":"pve-01.lab","ip":"192.168.1.10","os":"Debian 12","kernel":"6.8","arch":"x86_64",
         "agent_version":"1.4.0","pve_node":"pve-01","muted":false,"mcp_hidden":false,"tags":["prod","lab"],
         "ct_autoinstall":true,"dns":[],"last_seen":1764800000,"status":"ok",
         "issues":[{"level":"warn","message":"hot"}],"installed":true,"oci":false,
         "cpu":28.5,"mem":46.2,"swap":2.0,"uptime_s":3542400,"temp":46,"rx":4200000.0,"tx":1800000.0,
         "updates":3,"security":1,"disk":63.4,"agent_outdated":false,"reboot_required":false,
         "containers_running":4,"containers_total":5,"services_running":38,"services_failed":0,"services_total":40,
         "guests":[{"vmid":110,"name":"web-01","kind":"lxc","status":"running","node":"pve-01","oci":false,"os":"Debian 12","ip":"192.168.1.21","uptime_s":100,"cpu_pct":1.2,"mem_used":1,"mem_total":2,"disk_used":1,"disk_total":2}],
         "vpn":[]}
        """
        if let host = decode(Host.self, hostJSON) {
            expect(host.name == "pve-01", "host name")
            expect(host.ip == "192.168.1.10", "host ip")
            expect(host.agentVersion == "1.4.0", "agent_version")
            expect(host.tagList == ["prod", "lab"], "tags as a list")
            expect(host.cpu == 28.5 && host.uptimeS == 3_542_400, "cpu and uptime_s")
            expect(host.level == .ok, "status to level")
            expect(host.guests?.first?.vmid == 110, "guests")
            expect(host.displayKind == "proxmox", "display kind")
        }

        if let tags = decode(Host.self, hostJSON.replacingOccurrences(of: "\"tags\":[\"prod\",\"lab\"]", with: "\"tags\":\"prod, lab\"")) {
            expect(tags.tagList == ["prod", "lab"], "tags as a comma separated string")
        }

        let detailJSON = """
        {"id":"h1","name":"pve-01","kind":"physical","status":"warn","parent":"","vmid":0,"guest_vmid":0,"hostname":"pve-01.lab","ip":"192.168.1.10","os":"Debian 12","kernel":"6.1","arch":"x86_64","agent_version":"1.4.0","pve_node":"","muted":false,"mcp_hidden":false,"tags":"prod","last_seen":1764800000,"installed":true,"oci":false,"reboot_required":false,"agent_outdated":false,"cpu":76.0,"mem":82.0,"uptime_s":1000.0,"updates":12,"security":5,"containers_running":0,"containers_total":0,"services_running":1,"services_failed":1,"services_total":2,
         "disks":[{"mount":"/data","used":43700000000000,"total":48000000000000,"fs":"xfs","device":"/dev/md2"}],
         "containers":[{"name":"plex","image":"plexinc/pms","state":"running","status":"Up 9 days","id":"b1","cpu_pct":22.5,"mem_used":1200000000,"mem_limit":4000000000,"mem_pct":30}],
         "smart":[{"device":"/dev/sdb","model":"Toshiba","health":"crit","life_left_pct":12,"temp_c":52,"power_on_hours":31120,"reason":"test failed","kind":"HDD","serial":"T2","capacity":16000000000000,"bad_sectors":184}],
         "update_list":[{"name":"openssl","from":"3.0.13","to":"3.0.16","security":true}],
         "services":[{"name":"sshd","active":"active","sub":"running","description":"OpenSSH"}],
         "alerting":{"checks":["disk"],"warn":85,"crit":95,"temp_warn":0,"temp_crit":0,"offline_min":10,"ignore":["/boot"]}}
        """
        if let detail = decode(Host.self, detailJSON) {
            expect(detail.disks?.first?.pct ?? 0 > 90, "disk percentage")
            expect(detail.smart?.first?.lifeLeftPct == 12, "smart life_left_pct")
            expect(detail.smart?.first?.level == .crit, "smart health level")
            expect(detail.updateList?.first?.security == true, "security update")
            expect(detail.services?.first?.name == "sshd", "service name")
            expect(detail.alerting?.offlineMin == 10, "alerting offline_min")
        }

        let overviewJSON = """
        {"hosts_online":12,"hosts_total":14,"alerts":3,"alerts_crit":1,"hosts_to_update":5,
         "containers_running":21,"containers_total":23,"availability_7d":99.94,"cpu":22.4,"mem":45.8,
         "storage":[{"host":"nas-01","host_id":"n1","mount":"/srv","used":1000,"total":2000,"pct":50.0}],
         "thresholds":{"warn":75,"crit":90,"temp_warn":80,"temp_crit":90}}
        """
        if let overview = decode(Overview.self, overviewJSON) {
            expect(overview.hostsOnline == 12 && overview.hostsTotal == 14, "overview hosts")
            expect(overview.availability7D == 99.94, "availability_7d")
            expect(overview.storage?.first?.pct == 50, "overview storage")
            expect(overview.thresholds?.warn == 75, "thresholds")
        }

        let probesJSON = """
        [{"id":"p1","name":"Passerelle","type":"ping","target":"192.168.1.1","up":true,"latency_ms":0.9,
          "message":"ok","cert_days":null,"warn_days":21,"readings":[],"history":[true,false,true],
          "muted":false,"mcp_hidden":false,"uptime_90d":99.99,"days":[99.0,null],"interval_s":30}]
        """
        if let probes = decode([Probe].self, probesJSON), let probe = probes.first {
            expect(probe.up == true && probe.latencyMs == 0.9, "probe status")
            expect(probe.history == [true, false, true], "probe history bools")
            expect(probe.uptime90D == 99.99, "probe uptime_90d")
            expect(probe.intervalS == 30, "probe interval_s")
            expect(probe.level == .ok, "probe level")
        }

        let seriesJSON = """
        [{"t":1764800000,"cpu":21.0,"mem":44.0},{"t":1764800300,"cpu":23.5,"mem":45.2}]
        """
        if let series = decode([SeriesPoint].self, seriesJSON) {
            expect(series.count == 2 && series[1].cpu == 23.5, "series points")
            expect(series[0].date.timeIntervalSince1970 == 1_764_800_000, "series time")
        }

        let mapJSON = """
        [{"label":"Internet","state":"ok","type":"internet","parent":null,"x":0.0,"y":0.0,"id":"internet","detail":{},"link":null},
         {"label":"pve-01","state":"ok","type":"proxmox","parent":0,"x":1.0,"y":2.0,"id":"pve","detail":{"Adresse":"192.168.1.10","CPU":null},"link":"/hosts/pve"}]
        """
        if let nodes = decode([MapNode].self, mapJSON) {
            expect(nodes.count == 2 && nodes[1].parent == 0, "map parent index")
            expect(nodes[1].detail?.values.first?.0 == "Adresse", "map detail")
        }

        let alertsJSON = """
        {"page":1,"perPage":20,"totalItems":1,"totalPages":1,
         "items":[{"id":"a1","message":"disk full","severity":"crit","host":"h1","open":true,
                   "created":"2026-12-03 10:00:00.000Z","key":"k"}]}
        """
        if let alerts = decode(AlertList.self, alertsJSON) {
            expect(alerts.items.first?.level == .crit, "alert severity")
            expect(Fmt.ago(alerts.items.first?.created) != "—", "PocketBase date parsed")
        }

        let managerJSON = """
        {"categories":[{"name":"Serveurs","total":4,"in_service":4}],"addresses":187,"vlans":5,
         "running_deploys":1,"hardware":32,"virtual":18,"open_tasks":4,"open_interventions":2,
         "subnets":[{"id":"s1","name":"LAN","cidr":"192.168.1.0/24","vlan":1,"gateway":"192.168.1.1",
                     "section":"Maison","vrf":"","location":"","threshold":80.0,"parent":null,"depth":0,
                     "used":158,"capacity":"254","pct":62.2}],
         "conflicts":[{"severity":"crit","kind":"address","address":"192.168.1.42","message":"dup"}],
         "tasks":[{"id":"t1","title":"Update","description":"","due":"2026-12-04 08:00:00.000Z","done":false,"status":"todo","tags":"prod"}],
         "deployments":[{"id":"d1","name":"Migration","status":"done","created":"2026-11-24 09:00:00.000Z"}],
         "linked":true}
        """
        if let manager = decode(ManagerOverview.self, managerJSON) {
            expect(manager.categories.first?.inService == 4, "category in_service")
            expect(manager.subnets.first?.pct == 62.2, "subnet pct")
            expect(manager.tasks.first?.tagList == ["prod"], "task tags")
            expect(manager.conflicts.first?.level == .crit, "conflict level")
            expect(manager.linked == true, "manager linked")
        }

        // Telling the servers apart, whatever field their address was typed in.
        let monitorOverview = try! JSONSerialization.jsonObject(with: Data(#"{"hosts_online":0,"hosts_total":0}"#.utf8)) as! [String: Any]
        let managerOverview = try! JSONSerialization.jsonObject(with: Data(managerJSON.utf8)) as! [String: Any]
        expect(NyxClient.role(ofOverview: monitorOverview) == .monitor, "role: monitor")
        expect(NyxClient.role(ofOverview: managerOverview) == .manager, "role: manager")
        expect(NyxClient.role(ofOverview: ["error": "x"]) == nil, "role: neither")
        expect(NyxClient.monitorAddress(ofLink: ["url": "https://mon.lan", "token": "t"]) == "https://mon.lan", "link: direct")
        expect(NyxClient.monitorAddress(ofLink: ["url": "https://relay.dev", "relay_key": "ab"]) == nil, "link: relay skipped")
        expect(NyxClient.monitorAddress(ofLink: [:]) == nil, "link: none")
        expect(NyxClient.sibling(of: "http://192.168.1.10:8081") == "http://192.168.1.10:8082", "sibling: monitor to manager")
        expect(NyxClient.sibling(of: "http://nas:8082") == "http://nas:8081", "sibling: manager to monitor")
        expect(NyxClient.sibling(of: "https://management.ngrt.fr") == nil, "sibling: no default port")

        // Inventory records, and the links of the label QR codes.
        if let list = decode(InventoryList.self, #"{"items":[{"id":"abc123","name":"pve-01","price":0,"rack_u":4,"vcpu":2.5,"online":true,"mgmt_ip":"10.0.0.2","warranty_until":"2027-01-01","notes":""}]}"#) {
            let item = list.items[0]
            expect(item.id == "abc123" && item.name == "pve-01", "item: id and name")
            expect(item["price"] == "" && item["rack_u"] == "4" && item["vcpu"] == "2.5", "item: numbers, zero as empty")
            expect(item["online"] == "oui" && item["notes"] == "", "item: flag, empty text")
            expect(item["mgmt_ip"] == "10.0.0.2" && item["warranty_until"] == "2027-01-01", "item: the server's field names")
        }
        let label = URL(string: "https://management.ngrt.fr/hardware/k3q9x2m1v8p0a7d")!
        expect(NyxLink.item(from: label) == ItemRef(kind: .hardware, recordID: "k3q9x2m1v8p0a7d"), "link: label QR")
        expect(NyxLink.item(from: URL(string: "http://nas:8082/nyx/virtual/abc?x=1")!) == ItemRef(kind: .virtual, recordID: "abc"), "link: under a prefix")
        expect(NyxLink.item(from: URL(string: "nyx://item/virtual/v1")!) == ItemRef(kind: .virtual, recordID: "v1"), "link: nyx item")
        expect(NyxLink.item(from: NyxLink.open(label)!) == ItemRef(kind: .hardware, recordID: "k3q9x2m1v8p0a7d"), "link: nyx open round trip")
        expect(NyxLink.item(from: URL(string: "https://x/hosts/abc")!) == nil, "link: not an item")
        expect(NyxLink.item(from: URL(string: "https://x/hardware/a%2F..")!) == nil, "link: odd id refused")
        expect(NyxLink.item(from: URL(string: "ftp://x/hardware/abc")!) == nil, "link: other scheme")

        print(failures == 0 ? "ALL DECODE CHECKS PASSED" : "\(failures) FAILURE(S)")
        exit(failures == 0 ? 0 : 1)
    }
}
