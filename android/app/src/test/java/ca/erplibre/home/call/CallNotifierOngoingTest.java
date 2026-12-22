package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;

import ca.erplibre.home.chatpush.ChatPushOpen;

import org.junit.Test;

/**
 * A tap on the ongoing call's notification opens the call screen: the path
 * its content intent carries (ChatPushOpen.open, which accepts only an
 * allowed path; ChatPushOpenTest).
 */
public class CallNotifierOngoingTest {

    @Test
    public void theOngoingNotificationOpensTheCallScreen() {
        assertEquals("/chat/call", CallNotifier.ongoingPath());
        assertEquals(ChatPushOpen.CALL_SCREEN, CallNotifier.ongoingPath());
    }
}
