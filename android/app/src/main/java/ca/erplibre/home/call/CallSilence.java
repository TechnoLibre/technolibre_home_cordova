package ca.erplibre.home.call;

import ca.erplibre.home.chatpush.QuietHours;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Whether an invitation shows without sound or vibration, for native code:
 * the rule of callService.ts isSilenced. The conversation or the account
 * is muted until an Odoo date still ahead of now, or the minute of the day
 * (local time) is inside the account's quiet hours (QuietHours.inside);
 * alwaysRing overrides all three. Capacitor-free and Android-free; the
 * shared table src/__tests__/fixtures/call/silence_cases.json pins both
 * sides to the same answers.
 */
public final class CallSilence {

    /**
     * An Odoo datetime once its first space is a "T", as JS Date.parse reads
     * it with a "Z" appended: a date, then optionally hours and minutes,
     * seconds, and a fraction.
     */
    private static final Pattern DT = Pattern.compile(
        "(\\d{4})-(\\d{2})-(\\d{2})(?:T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?)?");

    private CallSilence() {}

    public static boolean silenced(String muteUntilDt, String globalMuteUntil, long nowMs,
            boolean quietOn, int from, int to, int minuteOfDay, boolean alwaysRing) {
        if (alwaysRing) return false;
        if (ahead(muteUntilDt, nowMs) || ahead(globalMuteUntil, nowMs)) return true;
        return quietOn && QuietHours.inside(from, to, minuteOfDay);
    }

    /** Whether an Odoo UTC date is set, readable, and still ahead of nowMs (chatUnread.ts ahead). */
    static boolean ahead(String dt, long nowMs) {
        if (dt == null || dt.isEmpty()) return false;
        long until = utcMs(dt);
        return until != Long.MIN_VALUE && until > nowMs;
    }

    /**
     * Epoch milliseconds of an Odoo "YYYY-MM-DD HH:MM:SS" UTC string
     * ("muted forever" is year 9999), Long.MIN_VALUE when unreadable. It
     * reads what the WebView's Date.parse reads of the same string with
     * its first space made a "T" and a "Z" appended: a day past the end of
     * its month rolls into the next one, 24:00:00 is the next midnight, a
     * date alone is its midnight, and a fraction counts to the millisecond.
     */
    static long utcMs(String dt) {
        int space = dt.indexOf(' ');
        String s = space < 0 ? dt : dt.substring(0, space) + "T" + dt.substring(space + 1);
        Matcher m = DT.matcher(s);
        if (!m.matches()) return Long.MIN_VALUE;
        int year = Integer.parseInt(m.group(1));
        int month = Integer.parseInt(m.group(2));
        int day = Integer.parseInt(m.group(3));
        int hour = m.group(4) == null ? 0 : Integer.parseInt(m.group(4));
        int minute = m.group(5) == null ? 0 : Integer.parseInt(m.group(5));
        int second = m.group(6) == null ? 0 : Integer.parseInt(m.group(6));
        String frac = m.group(7) == null ? "" : m.group(7);
        int millis = frac.isEmpty() ? 0 : Integer.parseInt((frac + "00").substring(0, 3));
        if (month < 1 || month > 12 || day < 1 || day > 31) return Long.MIN_VALUE;
        if (minute > 59 || second > 59 || hour > 24) return Long.MIN_VALUE;
        if (hour == 24 && (minute != 0 || second != 0 || frac.replace("0", "").length() > 0)) return Long.MIN_VALUE;
        long days = daysFromCivil(year, month, 1) + day - 1;
        return ((days * 24 + hour) * 60 + minute) * 60_000L + second * 1000L + millis;
    }

    /** Days from 1970-01-01 to the given proleptic Gregorian date. */
    private static long daysFromCivil(int y, int m, int d) {
        long year = m <= 2 ? y - 1 : y;
        long era = Math.floorDiv(year, 400L);
        long yoe = year - era * 400;
        long doy = (153L * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
        long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097 + doe - 719468;
    }
}
