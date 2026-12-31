package ca.erplibre.home.media;

import java.util.ArrayList;
import java.util.List;

/**
 * The connection of DeckPlayerBridge to the playback service, free of
 * Android types: C is the controller. join() connects when the service
 * runs (RunningSignal) and no connection is under way or made; connect()
 * connects whatever the service, a command starting it. follow() joins
 * now and at each later start of the service, until release(): a service
 * started after it, the screen already off, is joined too.
 *
 * Each connection reports through its Attempt, connected(c) or failed(),
 * which a timeout calls too; an attempt failed, released or superseded is
 * dropped (the Runnable its connect returned runs) and its later reports
 * are ignored. disconnected(c) drops the connection of c and keeps
 * following. whenReady(task) runs task once settled(): connected, or no
 * connection under way, so a press made while one is under way reads the
 * player once connected. dropUnlessFollowing() drops a connection made
 * after release(), once the command it served settles. changed is told
 * of each connection made or lost.
 * Main looper only.
 */
public final class PlayerLink<C> {

    /** Starts the connections. */
    public interface Connector<C> {
        /** Starts a connection that reports to attempt; returns what drops it, null for nothing. */
        Runnable connect(PlayerLink<C>.Attempt attempt);
    }

    /** One connection, from connect() to its report. */
    public final class Attempt {
        private Attempt() {}

        /** The connection is made: c is the controller. */
        public void connected(C c) {
            if (this != current) return;
            controller = c;
            runWaiting();
            changed.run();
        }

        /** The connection failed or timed out: it is dropped, and the waiting tasks run on no player. */
        public void failed() {
            if (this != current) return;
            dropConnection();
            runWaiting();
        }
    }

    private final RunningSignal service;
    private final Connector<C> connector;
    private final Runnable changed;
    private final Runnable onStart = this::serviceStarted;

    /** The connection under way or made; null when none. */
    private Attempt current;
    /** Drops current; null while connect() has not returned yet, or with no connection. */
    private Runnable drop;
    /** The controller of current once connected; null before and after. */
    private C controller;
    private boolean following;
    /** Tasks waiting for the connection, in order. */
    private final List<Runnable> waiting = new ArrayList<>();

    public PlayerLink(RunningSignal service, Connector<C> connector, Runnable changed) {
        this.service = service;
        this.connector = connector;
        this.changed = changed;
    }

    /** Connects when the service runs and no connection is under way or made. */
    public void join() {
        if (current == null && service.running()) connect();
    }

    /** Connects when no connection is under way or made, the service running or not. */
    public void connect() {
        if (current != null) return;
        Attempt a = new Attempt();
        current = a;
        drop = null;
        Runnable d = connector.connect(a);
        if (current == a) drop = d;
        else if (d != null) d.run();  // a failed while it started
    }

    /** Joins now, then at each start of the service until release(). */
    public void follow() {
        if (!following) {
            following = true;
            service.watch(onStart);
        }
        join();
    }

    private void serviceStarted() {
        if (following) join();
    }

    /** Whether the link follows the service: from follow() until release(). */
    public boolean following() {
        return following;
    }

    /** Drops the connection unless the link follows the service: a
     *  command run after release() keeps no controller once it settles. */
    public void dropUnlessFollowing() {
        if (!following) dropConnection();
    }

    /** Whether a controller is connected. */
    public boolean connected() {
        return controller != null;
    }

    /** The connected controller, null without one. */
    public C controller() {
        return controller;
    }

    /** Whether the player's state is known: connected, or no connection under way. */
    public boolean settled() {
        return controller != null || current == null;
    }

    /** Runs task once settled(): at once, or once the connection completes or fails. */
    public void whenReady(Runnable task) {
        if (settled()) task.run();
        else waiting.add(task);
    }

    /** The connection of c is lost: dropped, the link still following. */
    public void disconnected(C c) {
        if (c == null || c != controller) return;
        dropConnection();
        changed.run();
    }

    /** Stops following and drops the connection and the waiting tasks. */
    public void release() {
        following = false;
        service.unwatch(onStart);
        waiting.clear();
        dropConnection();
    }

    private void dropConnection() {
        Runnable d = drop;
        current = null;
        drop = null;
        controller = null;
        if (d != null) d.run();
    }

    private void runWaiting() {
        List<Runnable> tasks = new ArrayList<>(waiting);
        waiting.clear();
        for (Runnable t : tasks) t.run();
    }
}
