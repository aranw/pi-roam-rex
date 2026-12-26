// The plugin's texts people read: the Rex host kind's title, its ticks, its Settings words and the problems it shows.

import { rexPlugin } from "./plugin.ts";

export const messages = rexPlugin.messages({
	en: {
		kindTitle: "Rex host",
		tickEdit: "Edit",
		host: "Rex host",
		hostHint: "The host's label in Rex, as `rex hosts` lists it.",
		hostPlaceholder: "headcode-rex",
		hostRequired: "Enter a Rex host.",
		statusReady: "Ready",
		statusUnavailable: "Unavailable",
		problemTitle: "Last problem",
		reconnect: "Try again",
		save: "Save",
		connectFailed: "Could not connect to this Rex host.",
		hostMissing: "Rex does not know this host. Check the label with `rex hosts`.",
		noRex: "The rex command could not be run on this Pi's machine.",
		relayFailed: "The helper could not be started on this Rex host.",
		notAgent: "Rex: only a session's agent working on this Rex host here may reach it.",
	},
	de: {
		kindTitle: "Rex-Host",
		tickEdit: "Bearbeiten",
		host: "Rex-Host",
		hostHint: "Die Bezeichnung des Hosts in Rex, wie `rex hosts` sie auflistet.",
		hostPlaceholder: "headcode-rex",
		hostRequired: "Gib einen Rex-Host ein.",
		statusReady: "Bereit",
		statusUnavailable: "Nicht erreichbar",
		problemTitle: "Letztes Problem",
		reconnect: "Erneut versuchen",
		save: "Speichern",
		connectFailed: "Verbindung zu diesem Rex-Host nicht möglich.",
		hostMissing: "Rex kennt diesen Host nicht. Prüfe die Bezeichnung mit `rex hosts`.",
		noRex: "Der Befehl rex konnte auf dem Rechner dieses Pi nicht ausgeführt werden.",
		relayFailed: "Der Helfer konnte auf diesem Rex-Host nicht gestartet werden.",
		notAgent: "Rex: Nur der Agent einer Sitzung, der hier auf diesem Rex-Host arbeitet, darf ihn erreichen.",
	},
});
