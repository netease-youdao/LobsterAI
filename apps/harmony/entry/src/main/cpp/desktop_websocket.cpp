#include <napi/native_api.h>
#include <curl/curl.h>

#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <deque>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <poll.h>
#include <pthread.h>
#include <string>
#include <unistd.h>
#include <unordered_map>

namespace {
using Clock = std::chrono::steady_clock;
constexpr size_t maxMessage = 65536;
constexpr size_t maxQueuedBytes = 4 * maxMessage;
constexpr size_t maxQueuedMessages = 32;
constexpr const char *systemCA = "/etc/ssl/certs/cacert.pem";
enum EventType { Open = 1, Text, Close, Error };
struct Event {
    EventType type;
    int code;
    std::string text;
};

struct Connection {
    napi_env env = nullptr;
    napi_threadsafe_function events = nullptr;
    int id = 0;
    int wake[2] = {-1, -1};
    std::string url;
    std::atomic<bool> stopped{false};
    std::atomic<bool> opened{false};
    std::mutex mutex;
    std::deque<std::string> outgoing;
    size_t queuedBytes = 0;
    ~Connection() {
        for (int fd : wake) {
            if (fd >= 0) ::close(fd);
        }
    }
    void signal() const {
        const char value = 1;
        ssize_t count;
        do { count = write(wake[1], &value, 1); } while (count < 0 && errno == EINTR);
        // A full pipe already has a pending wake-up.
    }
    void cancel() {
        stopped = true;
        signal();
    }
    bool emit(EventType type, int code = 0, std::string text = {}) {
        if (stopped) return false;
        auto event = std::make_unique<Event>(Event{type, code, std::move(text)});
        // Backpressure only the socket worker. Closing the environment wakes a blocked producer.
        if (napi_call_threadsafe_function(events, event.get(), napi_tsfn_blocking) != napi_ok) return false;
        event.release();
        return true;
    }
};

std::mutex registryMutex;
std::unordered_map<int, std::shared_ptr<Connection>> connections;
int nextId = 1;

napi_value number(napi_env env, int n) {
    napi_value v;
    napi_create_int32(env, n, &v);
    return v;
}

void dispatch(napi_env env, napi_value callback, void *, void *data) {
    std::unique_ptr<Event> event(static_cast<Event *>(data));
    if (!env || !callback) return;
    napi_value receiver, text;
    napi_get_undefined(env, &receiver);
    if (napi_create_string_utf8(env, event->text.data(), event->text.size(), &text) != napi_ok) return;
    napi_value args[] = {number(env, event->type), number(env, event->code), text};
    napi_call_function(env, receiver, callback, 3, args, nullptr);
}

bool readString(napi_env env, napi_value value, size_t max, std::string &out) {
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size > max) return false;
    out.resize(size + 1);
    if (napi_get_value_string_utf8(env, value, out.data(), out.size(), &size) != napi_ok) return false;
    out.resize(size);
    return true;
}

std::shared_ptr<Connection> lookup(napi_env env, napi_value handle) {
    int32_t id;
    if (napi_get_value_int32(env, handle, &id) != napi_ok) return {};
    std::lock_guard<std::mutex> lock(registryMutex);
    auto it = connections.find(id);
    if (it == connections.end() || it->second->env != env) return {};
    return it->second;
}

int checkProgress(void *p, curl_off_t, curl_off_t, curl_off_t, curl_off_t) {
    return static_cast<Connection *>(p)->stopped ? 1 : 0;
}

size_t discardBody(char *, size_t size, size_t count, void *) { return size * count; }

bool configure(CURL *curl, Connection &c) {
    return curl_easy_setopt(curl, CURLOPT_URL, c.url.c_str()) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_PROTOCOLS_STR, "wss") == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_CONNECT_ONLY, 2L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 0L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_CAINFO, systemCA) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, 12000L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, checkProgress) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_XFERINFODATA, &c) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L) == CURLE_OK &&
           curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, discardBody) == CURLE_OK;
}

bool validText(const std::string &s) {
    auto *p = reinterpret_cast<const unsigned char *>(s.data());
    auto *end = p + s.size();
    while (p < end) {
        unsigned a = *p++;
        if (a < 0x80) continue;
        unsigned count = a < 0xe0 ? 1 : a < 0xf0 ? 2 : 3;
        if (a < 0xc2 || a > 0xf4 || static_cast<size_t>(end - p) < count) return false;
        if ((a == 0xe0 && *p < 0xa0) || (a == 0xed && *p > 0x9f) ||
            (a == 0xf0 && *p < 0x90) || (a == 0xf4 && *p > 0x8f)) return false;
        for (unsigned i = 0; i < count; ++i) if ((*p++ & 0xc0) != 0x80) return false;
    }
    return true;
}

bool waitSocket(Connection &c, curl_socket_t fd, short events, int timeout) {
    pollfd fds[] = {{fd, events, 0}, {c.wake[0], POLLIN, 0}};
    int count;
    do { count = poll(fds, 2, timeout); } while (count < 0 && errno == EINTR && !c.stopped);
    if (count < 0) return false;
    if (fds[1].revents & POLLIN) {
        char buffer[128];
        while (read(c.wake[0], buffer, sizeof(buffer)) > 0) {}
    }
    return !(fds[0].revents & POLLNVAL);
}

bool writeFrame(CURL *curl, Connection &c, curl_socket_t fd, const std::string &body, unsigned flags) {
    size_t pos = 0;
    auto deadline = Clock::now() + std::chrono::seconds(5);
    do {
        size_t sent = 0;
        CURLcode result = curl_ws_send(curl, body.data() + pos, body.size() - pos, &sent, 0, flags);
        if (result != CURLE_OK && result != CURLE_AGAIN) return false;
        pos += sent;
        if (result == CURLE_OK && pos == body.size()) return true;
        if (c.stopped || Clock::now() >= deadline || !waitSocket(c, fd, POLLOUT, 200)) return false;
    } while (true);
}

bool drainOutgoing(CURL *curl, Connection &c, curl_socket_t fd) {
    std::deque<std::string> messages;
    {
        std::lock_guard<std::mutex> lock(c.mutex);
        messages.swap(c.outgoing);
        c.queuedBytes = 0;
    }
    for (const auto &s : messages) {
        if (c.stopped || !writeFrame(curl, c, fd, s, CURLWS_TEXT)) return false;
    }
    return true;
}

void finishClose(CURL *curl, Connection &c, curl_socket_t fd, int code) {
    std::string payload;
    if (code != 1005) {
        payload.push_back(static_cast<char>(code >> 8));
        payload.push_back(static_cast<char>(code & 255));
    }
    writeFrame(curl, c, fd, payload, CURLWS_CLOSE);
}

bool remoteCloseCode(int code) {
    return (code >= 3000 && code <= 4999) || (code >= 1000 && code <= 1014 &&
        code != 1004 && code != 1005 && code != 1006);
}

int receive(CURL *curl, Connection &c, curl_socket_t fd) {
    std::string text;
    std::string closeBody;
    while (!c.stopped) {
        if (!drainOutgoing(curl, c, fd)) return 1006;
        char bytes[4096];
        size_t size = 0;
        const curl_ws_frame *meta = nullptr;
        auto rc = curl_ws_recv(curl, bytes, sizeof(bytes), &size, &meta);
        if (rc == CURLE_AGAIN) {
            if (!waitSocket(c, fd, POLLIN, -1)) return 1006;
            continue;
        }
        if (rc != CURLE_OK || !meta) return 1006;
        if (meta->flags & CURLWS_CLOSE) {
            if (closeBody.size() + size > 125) return 1002;
            closeBody.append(bytes, size);
            if (meta->bytesleft) continue;
            if (closeBody.empty()) return 1005;
            if (closeBody.size() == 1) return 1002;
            int code = (static_cast<unsigned char>(closeBody[0]) << 8) | static_cast<unsigned char>(closeBody[1]);
            if (!remoteCloseCode(code)) return 1002;
            return validText(closeBody.substr(2)) ? code : 1007;
        }
        if (meta->flags & (CURLWS_PING | CURLWS_PONG)) continue;  // libcurl handles ping responses.
        if (meta->flags & CURLWS_BINARY) return 1003;
        if (meta->bytesleft < 0 || static_cast<uint64_t>(meta->bytesleft) > maxMessage ||
            text.size() + size + static_cast<size_t>(meta->bytesleft) > maxMessage) return 1009;
        text.append(bytes, size);
        if (!meta->bytesleft && !(meta->flags & CURLWS_CONT)) {
            if (!validText(text)) return 1007;
            if (!c.emit(Text, 0, std::move(text))) return 1001;
            text.clear();
        }
    }
    return 1000;
}

void run(Connection &c) {
    static const CURLcode initialized = curl_global_init(CURL_GLOBAL_DEFAULT);
    using Handle = std::unique_ptr<CURL, decltype(&curl_easy_cleanup)>;
    Handle curl(initialized == CURLE_OK ? curl_easy_init() : nullptr, curl_easy_cleanup);
    if (!curl || !configure(curl.get(), c)) { c.emit(Error); return; }
    auto rc = curl_easy_perform(curl.get());
    long status = 0;
    curl_easy_getinfo(curl.get(), CURLINFO_RESPONSE_CODE, &status);
    if (rc != CURLE_OK || status != 101) {
        c.emit(Error, static_cast<int>(status));
        return;
    }
    curl_socket_t fd = CURL_SOCKET_BAD;
    if (curl_easy_getinfo(curl.get(), CURLINFO_ACTIVESOCKET, &fd) != CURLE_OK || fd == CURL_SOCKET_BAD) {
        c.emit(Error);
        return;
    }
    c.opened = true;
    if (!c.emit(Open)) return;
    int code = receive(curl.get(), c, fd);
    c.opened = false;
    if (code != 1006) finishClose(curl.get(), c, fd, code);
    c.emit(Close, code);
}

void *worker(void *arg) {
    std::unique_ptr<std::shared_ptr<Connection>> owner(static_cast<std::shared_ptr<Connection> *>(arg));
    auto c = *owner;
    run(*c);
    {
        std::lock_guard<std::mutex> lock(registryMutex);
        connections.erase(c->id);
    }
    napi_release_threadsafe_function(c->events, napi_tsfn_release);
    return nullptr;
}

bool makeWakePipe(Connection &c) {
    if (pipe(c.wake) != 0) return false;
    for (int fd : c.wake) {
        if (fcntl(fd, F_SETFL, O_NONBLOCK) == -1 || fcntl(fd, F_SETFD, FD_CLOEXEC) == -1) return false;
    }
    return true;
}

napi_value start(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2], name;
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    auto c = std::make_shared<Connection>();
    if (argc != 2 || !readString(env, args[0], 8192, c->url) || c->url.compare(0, 6, "wss://") != 0 ||
        c->url.find('\0') != std::string::npos || !makeWakePipe(*c)) return number(env, 0);
    napi_create_string_utf8(env, "DesktopWebSocket", NAPI_AUTO_LENGTH, &name);
    if (napi_create_threadsafe_function(env, args[1], nullptr, name, 16, 1, nullptr, nullptr, nullptr,
                                        dispatch, &c->events) != napi_ok) return number(env, 0);
    c->env = env;
    std::lock_guard<std::mutex> lock(registryMutex);
    if (connections.size() < 8) {
        if (nextId == INT32_MAX) nextId = 1;
        while (connections.count(nextId)) ++nextId;
        c->id = nextId++;
        connections.emplace(c->id, c);
        auto arg = std::make_unique<std::shared_ptr<Connection>>(c);
        pthread_t thread;
        if (pthread_create(&thread, nullptr, worker, arg.get()) == 0) {
            arg.release();
            pthread_detach(thread);
            return number(env, c->id);
        }
        connections.erase(c->id);
    }
    napi_release_threadsafe_function(c->events, napi_tsfn_abort);
    return number(env, 0);
}

napi_value sendText(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2], result;
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    auto c = argc == 2 ? lookup(env, args[0]) : nullptr;
    bool queued = false;
    std::string text;
    if (c && c->opened && !c->stopped && readString(env, args[1], maxMessage, text)) {
        std::lock_guard<std::mutex> lock(c->mutex);
        if (c->outgoing.size() < maxQueuedMessages && c->queuedBytes + text.size() <= maxQueuedBytes) {
            c->queuedBytes += text.size();
            c->outgoing.emplace_back(std::move(text));
            c->signal();
            queued = true;
        }
    }
    napi_get_boolean(env, queued, &result);
    return result;
}

napi_value closeSocket(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value handle, undefined;
    napi_get_cb_info(env, info, &argc, &handle, nullptr, nullptr);
    auto c = argc == 1 ? lookup(env, handle) : nullptr;
    if (c) c->cancel();
    napi_get_undefined(env, &undefined);
    return undefined;
}

void cleanup(void *data) {
    std::lock_guard<std::mutex> lock(registryMutex);
    for (const auto &entry : connections) {
        if (entry.second->env == data) entry.second->cancel();
    }
}

napi_value init(napi_env env, napi_value exports) {
    napi_property_descriptor methods[] = {
        {"start", nullptr, start, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"send", nullptr, sendText, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, closeSocket, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    napi_define_properties(env, exports, 3, methods);
    napi_add_env_cleanup_hook(env, cleanup, env);
    return exports;
}
} // namespace

static napi_module desktopSocketModule = {1, 0, nullptr, init, "desktop_websocket", nullptr, {0}};
extern "C" __attribute__((constructor)) void registerDesktopSocket() {
    napi_module_register(&desktopSocketModule);
}
