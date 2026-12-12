/* One selected PulseAudio sink input per process. Never record a default source. */
#define _POSIX_C_SOURCE 200809L
#include <pulse/pulseaudio.h>
#include <pulse/utf8.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

enum { RATE = 48000, FRAME_BYTES = 4, KEY_MAX_BYTES = 255 };
static const pa_sample_spec format = { PA_SAMPLE_S16LE, RATE, 2 };

typedef struct {
    pa_mainloop *loop;
    pa_mainloop_api *api;
    pa_context *context;
    pa_stream *stream;
    pa_io_event *output;
    bool done, ready, listing, found, recheck, first;
    int result;
    uint32_t id, sink, client, monitor;
    char key[KEY_MAX_BYTES + 1];
    /* A blocked consumer must not prevent stream removal or parent EOF handling. */
    unsigned char pending[RATE * FRAME_BYTES / 2];
    size_t read_pos, queued;
} app;

static void fail(app *a, const char *why) {
    if (a->done) return;
    fprintf(stderr, "%s\n", why);
    a->result = 1;
    a->done = true;
}

static void iterate(app *a) {
    if (pa_mainloop_iterate(a->loop, 1, NULL) < 0)
        fail(a, "PulseAudio event loop stopped.");
    pa_context_state_t state = pa_context_get_state(a->context);
    if (!PA_CONTEXT_IS_GOOD(state))
        fail(a, "Cannot connect to the local PulseAudio or PipeWire-Pulse server.");
    if (a->stream && !PA_STREAM_IS_GOOD(pa_stream_get_state(a->stream)))
        fail(a, "The selected application audio stream closed.");
}

static void wait_for(app *a, pa_operation *op) {
    if (!op) {
        fail(a, "The audio server rejected a request.");
        return;
    }
    while (!a->done && pa_operation_get_state(op) == PA_OPERATION_RUNNING) iterate(a);
    if (a->done) pa_operation_cancel(op);
    pa_operation_unref(op);
}

static void timeout(pa_mainloop_api *api, pa_time_event *event, const struct timeval *now, void *data) {
    (void)api; (void)event; (void)now;
    fail(data, "Timed out waiting for the local audio server.");
}

static void parent_input(pa_mainloop_api *api, pa_io_event *event, int fd, pa_io_event_flags_t flags, void *data) {
    (void)api; (void)event;
    app *a = data;
    if (flags & (PA_IO_EVENT_HANGUP | PA_IO_EVENT_ERROR)) {
        a->done = true;
        return;
    }
    char discard[128];
    ssize_t n = read(fd, discard, sizeof discard);
    if (n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN)) a->done = true;
}

static void flush_pcm(app *a) {
    while (a->queued && !a->done) {
        size_t count = sizeof a->pending - a->read_pos;
        if (count > a->queued) count = a->queued;
        ssize_t n = write(STDOUT_FILENO, a->pending + a->read_pos, count);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            a->api->io_enable(a->output, PA_IO_EVENT_OUTPUT);
            return;
        }
        if (n <= 0) {
            fail(a, "The audio receiver disconnected.");
            return;
        }
        a->read_pos = (a->read_pos + (size_t)n) % sizeof a->pending;
        a->queued -= (size_t)n;
    }
    a->api->io_enable(a->output, PA_IO_EVENT_NULL);
}

static void writable(pa_mainloop_api *api, pa_io_event *event, int fd, pa_io_event_flags_t flags, void *data) {
    (void)api; (void)event; (void)fd;
    if (flags & (PA_IO_EVENT_HANGUP | PA_IO_EVENT_ERROR))
        fail(data, "The audio receiver disconnected.");
    else flush_pcm(data);
}

static void incoming(pa_stream *s, size_t count, void *data) {
    (void)count;
    app *a = data;
    while (!a->done) {
        const void *buffer;
        size_t size;
        if (pa_stream_peek(s, &buffer, &size) < 0) {
            fail(a, "Could not read the selected audio stream.");
            return;
        }
        if (!size) return;
        if (size > sizeof a->pending - a->queued || size % FRAME_BYTES) {
            fail(a, "The audio receiver fell behind.");
            return;
        }
        size_t pos = (a->read_pos + a->queued) % sizeof a->pending;
        size_t first = sizeof a->pending - pos;
        if (first > size) first = size;
        if (buffer) {
            memcpy(a->pending + pos, buffer, first);
            memcpy(a->pending, (const unsigned char *)buffer + first, size - first);
        } else {
            /* A server-reported hole occupies time and must be represented by silence. */
            memset(a->pending + pos, 0, first);
            memset(a->pending, 0, size - first);
        }
        a->queued += size;
        if (pa_stream_drop(s) < 0) fail(a, "Could not advance the audio stream.");
        if (a->ready) flush_pcm(a);
    }
}

static void moved(pa_stream *stream, void *data) {
    (void)stream;
    fail(data, "The selected application's output device changed.");
}

static void json_string(const char *text) {
    putchar('"');
    for (const unsigned char *p = (const unsigned char *)text; *p; ++p) {
        if (*p == '"' || *p == '\\') putchar('\\');
        if (*p < 32) printf("\\u%04x", (unsigned)*p);
        else putchar(*p);
    }
    putchar('"');
}

static bool valid_key(const char *key) {
    if (!key || !key[0] || strlen(key) > KEY_MAX_BYTES || !pa_utf8_valid(key)) return false;
    for (const unsigned char *p = (const unsigned char *)key; *p; ++p)
        if (*p < 32 || *p == 127) return false;
    return true;
}

static const char *app_key(const pa_sink_input_info *input) {
    const char *id = pa_proplist_gets(input->proplist, PA_PROP_APPLICATION_ID);
    if (valid_key(id)) return id;
    const char *binary = pa_proplist_gets(input->proplist, PA_PROP_APPLICATION_PROCESS_BINARY);
    if (!binary) return NULL;
    const char *slash = strrchr(binary, '/');
    if (slash) binary = slash + 1;
    return valid_key(binary) ? binary : NULL;
}

static void sink_input(pa_context *context, const pa_sink_input_info *input, int end, void *data) {
    (void)context;
    app *a = data;
    if (end < 0) {
        fail(a, a->listing ? "Could not enumerate playback streams." : "The selected application is no longer playing.");
        return;
    }
    if (end || !input || a->done) return;
    const char *key = app_key(input);
    if (!key || input->sink == PA_INVALID_INDEX) return;
    if (a->listing) {
        const char *name = pa_proplist_gets(input->proplist, PA_PROP_APPLICATION_NAME);
        if (!name || !*name || !pa_utf8_valid(name) || strlen(name) > 255) name = key;
        printf("%s{\"id\":\"%u\",\"name\":", a->first ? "" : ",", input->index);
        json_string(name);
        fputs(",\"key\":", stdout);
        json_string(key);
        putchar('}');
        a->first = false;
        return;
    }
    if (input->index != a->id || (*a->key && strcmp(key, a->key) != 0)
        || (a->sink != PA_INVALID_INDEX && (a->sink != input->sink || a->client != input->client))) {
        fail(a, "The selected application or output device changed.");
        return;
    }
    a->found = true;
    a->sink = input->sink;
    a->client = input->client;
    memcpy(a->key, key, strlen(key) + 1);
}

static void check_input(app *a) {
    a->found = a->recheck = false;
    wait_for(a, pa_context_get_sink_input_info(a->context, a->id, sink_input, a));
    if (!a->found) fail(a, "The selected application is no longer playing.");
}

static void changed(pa_context *context, pa_subscription_event_type_t event, uint32_t id, void *data) {
    (void)context;
    app *a = data;
    if ((event & PA_SUBSCRIPTION_EVENT_FACILITY_MASK) != PA_SUBSCRIPTION_EVENT_SINK_INPUT || id != a->id) return;
    if ((event & PA_SUBSCRIPTION_EVENT_TYPE_MASK) == PA_SUBSCRIPTION_EVENT_CHANGE)
        a->recheck = true;
    else
        fail(a, "The selected application audio stream closed.");
}

static void subscribed(pa_context *context, int success, void *data) {
    (void)context;
    if (!success) fail(data, "Could not follow application playback changes.");
}

static void select_monitor(pa_context *context, const pa_sink_info *sink, int end, void *data) {
    app *a = data;
    if (end || !sink || a->done) return;
    if (sink->index != a->sink || sink->monitor_source == PA_INVALID_INDEX
        || !sink->monitor_source_name || !*sink->monitor_source_name) {
        fail(a, "The application has no monitorable output device.");
        return;
    }
    a->monitor = sink->monitor_source;
    a->stream = pa_stream_new(context, "Framecue application audio", &format, NULL);
    /* Set the selected input before connecting. A missing direct monitor is fatal. */
    if (!a->stream || pa_stream_set_monitor_stream(a->stream, a->id) < 0) {
        fail(a, "The audio server does not support individual playback streams.");
        return;
    }
    pa_stream_set_read_callback(a->stream, incoming, a);
    pa_stream_set_moved_callback(a->stream, moved, a);
    pa_buffer_attr attr = {
        .maxlength = UINT32_MAX, .tlength = UINT32_MAX, .prebuf = UINT32_MAX,
        .minreq = UINT32_MAX, .fragsize = RATE * FRAME_BYTES / 50
    };
    if (pa_stream_connect_record(a->stream, sink->monitor_source_name, &attr,
                                 PA_STREAM_DONT_MOVE | PA_STREAM_ADJUST_LATENCY) < 0)
        fail(a, "Could not monitor the selected application.");
}

static void check_monitor(pa_context *context, const pa_source_output_info *info, int end, void *data) {
    (void)context;
    app *a = data;
    if (end || !info || a->done) return;
    if (info->driver && strstr(info->driver, "PipeWire")) {
        /* PipeWire-Pulse points its recording node directly at the playback
         * node. Reject a server that silently used a whole sink instead. */
        char expected[16];
        snprintf(expected, sizeof expected, "%u", a->id);
        const char *target = pa_proplist_gets(info->proplist, "target.object");
        a->found = target && strcmp(target, expected) == 0;
    } else {
        /* Native PulseAudio's direct monitor is attached to the sink source. */
        a->found = info->source == a->monitor;
    }
}

static void capture(app *a, pa_time_event *timer) {
    pa_context_set_subscribe_callback(a->context, changed, a);
    wait_for(a, pa_context_subscribe(a->context, PA_SUBSCRIPTION_MASK_SINK_INPUT, subscribed, a));
    if (a->done) return;
    check_input(a);
    if (a->done) return;
    wait_for(a, pa_context_get_sink_info_by_index(a->context, a->sink, select_monitor, a));
    if (!a->stream) fail(a, "The selected application's output device is unavailable.");
    while (!a->done && pa_stream_get_state(a->stream) != PA_STREAM_READY) iterate(a);
    if (a->done) return;
    if (pa_stream_get_monitor_stream(a->stream) != a->id
        || !pa_sample_spec_equal(&format, pa_stream_get_sample_spec(a->stream))) {
        fail(a, "The audio server rejected the selected stream or format.");
        return;
    }
    a->found = false;
    wait_for(a, pa_context_get_source_output_info(a->context, pa_stream_get_index(a->stream), check_monitor, a));
    if (!a->found) fail(a, "The audio server did not confirm the requested application monitor.");
    if (a->done) return;
    check_input(a);
    if (a->done) return;
    a->api->time_restart(timer, NULL);
    a->ready = true;
    fputs("READY\n", stderr);
    fflush(stderr);
    flush_pcm(a);
    while (!a->done) {
        if (a->recheck) check_input(a);
        else iterate(a);
    }
}

static bool parse_id(const char *arg, uint32_t *id) {
    if (!*arg || strlen(arg) > 10) return false;
    uint64_t value = 0;
    while (*arg) {
        if (*arg < '0' || *arg > '9') return false;
        value = value * 10 + (unsigned)(*arg++ - '0');
    }
    if (value >= PA_INVALID_INDEX) return false;
    *id = (uint32_t)value;
    return true;
}

int main(int argc, char **argv) {
    app a = { .sink = PA_INVALID_INDEX, .first = true };
    a.listing = argc == 2 && !strcmp(argv[1], "list");
    if (!a.listing) {
        if ((argc != 3 && argc != 4) || strcmp(argv[1], "capture") || !parse_id(argv[2], &a.id)
            || (argc == 4 && !valid_key(argv[3]))) {
            fputs("Usage: framecue-audio list | capture <id> [key]\n", stderr);
            return 2;
        }
        if (argc == 4) memcpy(a.key, argv[3], strlen(argv[3]) + 1);
    }
    signal(SIGPIPE, SIG_IGN);
    a.loop = pa_mainloop_new();
    if (!a.loop) return 1;
    a.api = pa_mainloop_get_api(a.loop);
    a.context = pa_context_new(a.api, "Framecue audio");
    int flags = -1;
    if (!a.listing) {
        flags = fcntl(STDOUT_FILENO, F_GETFL);
        a.output = a.api->io_new(a.api, STDOUT_FILENO, PA_IO_EVENT_NULL, writable, &a);
        if (flags < 0 || fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) < 0 || !a.output
            || !a.api->io_new(a.api, STDIN_FILENO, PA_IO_EVENT_INPUT, parent_input, &a))
            fail(&a, "Could not open the application audio pipes.");
    }
    struct timeval deadline;
    pa_timeval_add(pa_gettimeofday(&deadline), 7000000);
    pa_time_event *timer = a.api->time_new(a.api, &deadline, timeout, &a);
    if (!timer || !a.context || pa_context_connect(a.context, NULL, PA_CONTEXT_NOAUTOSPAWN, NULL) < 0)
        fail(&a, "Cannot connect to the local PulseAudio or PipeWire-Pulse server.");
    while (!a.done && pa_context_get_state(a.context) != PA_CONTEXT_READY) iterate(&a);
    if (!a.done && pa_context_is_local(a.context) != 1)
        fail(&a, "A local audio server is required.");
    if (!a.done && a.listing) {
        putchar('[');
        wait_for(&a, pa_context_get_sink_input_info_list(a.context, sink_input, &a));
        puts("]");
        if (fflush(stdout) != 0) fail(&a, "Could not return the application list.");
    } else if (!a.done) {
        capture(&a, timer);
    }
    if (a.stream) {
        pa_stream_disconnect(a.stream);
        pa_stream_unref(a.stream);
    }
    if (a.context) {
        pa_context_disconnect(a.context);
        pa_context_unref(a.context);
    }
    pa_mainloop_free(a.loop);
    if (flags >= 0) fcntl(STDOUT_FILENO, F_SETFL, flags);
    return a.result;
}
