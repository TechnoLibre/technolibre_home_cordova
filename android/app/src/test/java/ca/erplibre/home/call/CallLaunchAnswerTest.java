package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class CallLaunchAnswerTest {

    @Test
    public void aLaunchAnswerIsTakenOnce() {
        CallLaunchAnswer a = new CallLaunchAnswer();
        a.keep("a/7");
        assertEquals("a/7", a.take("a/7"));
        assertNull(a.take("a/7"));
    }

    @Test
    public void anAnswerOfACallNoLongerHeldIsNull() {
        CallLaunchAnswer a = new CallLaunchAnswer();
        a.keep("a/7");
        assertNull(a.take(null));
        a.keep("a/7");
        assertNull(a.take("b/8"));
        // Taken by the read that refused it
        assertNull(a.take("a/7"));
    }

    @Test
    public void aLaterAnswerReplacesTheKeptOne() {
        CallLaunchAnswer a = new CallLaunchAnswer();
        a.keep("a/7");
        a.keep("b/8");
        assertEquals("b/8", a.take("b/8"));
    }

    @Test
    public void nothingKeptIsNull() {
        CallLaunchAnswer a = new CallLaunchAnswer();
        a.keep(null);
        assertNull(a.take("a/7"));
    }
}
