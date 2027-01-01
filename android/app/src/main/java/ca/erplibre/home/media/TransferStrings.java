package ca.erplibre.home.media;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * The texts the transfer service shows outside the WebView (channel,
 * progress notification, its buttons, and the notices of a stop), in the
 * app's language. JavaScript sends them through MediaSync.setStrings, which
 * keeps them under KEY of the app's preferences, so a service running with
 * the WebView gone reads them too. A mirrored non-empty value wins, else the
 * French FALLBACK, else the key itself; each "{name}" of the text is
 * replaced by args' value for name. No Android type.
 */
final class TransferStrings {

    static final String KEY = "transfer_strings";

    static final Map<String, String> FALLBACK;

    static {
        Map<String, String> f = new HashMap<>();
        f.put("channel", "Transferts avec Odoo");
        f.put("sending", "Envoi de « {album} »");
        f.put("receiving", "Téléchargement de « {album} »");
        f.put("files", "{done} sur {total} fichiers");
        f.put("pause", "Pause");
        f.put("resume", "Reprendre");
        f.put("cancel", "Annuler");
        f.put("waiting_network", "En attente du Wi-Fi");
        f.put("key_needed", "Ouvrez l'appli pour renouveler la clé d'appairage");
        f.put("time_limit", "Limite quotidienne d'Android atteinte : ouvrez l'appli pour reprendre");
        f.put("no_space", "Plus assez d'espace sur le téléphone");
        f.put("quota_exceeded", "Votre espace dans Odoo est plein");
        f.put("server_full", "Le serveur Odoo n'a plus de place");
        f.put("denied", "Accès au dossier perdu");
        f.put("done", "Transferts terminés");
        f.put("failed", "Des fichiers n'ont pas pu être transférés");
        FALLBACK = Collections.unmodifiableMap(f);
    }

    private TransferStrings() {}

    static String text(Map<String, String> mirror, String key, Map<String, String> args) {
        String value = mirror == null ? null : mirror.get(key);
        if (value == null || value.isEmpty()) value = FALLBACK.get(key);
        if (value == null) value = key;
        if (args != null) {
            for (Map.Entry<String, String> e : args.entrySet()) {
                value = value.replace("{" + e.getKey() + "}", e.getValue() == null ? "" : e.getValue());
            }
        }
        return value;
    }
}
