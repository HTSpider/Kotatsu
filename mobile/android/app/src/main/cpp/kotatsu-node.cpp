// Starts Node.js (nodejs-mobile's libnode) inside the app, running Kotatsu's own server. Node can only be started once
// per process, so the app keeps it running for as long as the process lives. Its console output goes to logcat
// under the tag "Kotatsu-node".
#include <jni.h>
#include <string>
#include <vector>
#include <cstdlib>
#include <cstring>
#include <pthread.h>
#include <unistd.h>
#include <android/log.h>

#include "node.h"

static int out_pipe[2];
static int err_pipe[2];

static void *forward(void *arg) {
    int fd = *static_cast<int *>(arg);
    int priority = fd == err_pipe[0] ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO;
    char buf[4096];
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf - 1)) > 0) {
        if (buf[n - 1] == '\n') --n;
        buf[n] = 0;
        __android_log_write(priority, "Kotatsu-node", buf);
    }
    return nullptr;
}

static void send_output_to_logcat() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    pipe(out_pipe);
    pipe(err_pipe);
    dup2(out_pipe[1], STDOUT_FILENO);
    dup2(err_pipe[1], STDERR_FILENO);
    pthread_t a, b;
    pthread_create(&a, nullptr, forward, &out_pipe[0]);
    pthread_create(&b, nullptr, forward, &err_pipe[0]);
    pthread_detach(a);
    pthread_detach(b);
}

// startNode(["node", "/path/main.mjs", ...], ["KEY=value", ...]): blocks until Node exits.
extern "C" JNIEXPORT jint JNICALL
Java_app_kotatsu_phone_NodeRunner_startNode(JNIEnv *env, jclass, jobjectArray arguments, jobjectArray environment) {
    for (jsize i = 0; i < env->GetArrayLength(environment); i++) {
        auto item = (jstring) env->GetObjectArrayElement(environment, i);
        const char *text = env->GetStringUTFChars(item, nullptr);
        std::string pair(text);
        env->ReleaseStringUTFChars(item, text);
        size_t eq = pair.find('=');
        if (eq != std::string::npos) setenv(pair.substr(0, eq).c_str(), pair.substr(eq + 1).c_str(), 1);
    }
    // Node wants all its arguments in one block of memory, one after another.
    jsize count = env->GetArrayLength(arguments);
    std::vector<std::string> args;
    size_t total = 0;
    for (jsize i = 0; i < count; i++) {
        auto item = (jstring) env->GetObjectArrayElement(arguments, i);
        const char *text = env->GetStringUTFChars(item, nullptr);
        args.emplace_back(text);
        env->ReleaseStringUTFChars(item, text);
        total += args.back().size() + 1;
    }
    char *block = static_cast<char *>(calloc(total, 1));
    std::vector<char *> argv;
    char *at = block;
    for (auto &a : args) {
        memcpy(at, a.c_str(), a.size());
        argv.push_back(at);
        at += a.size() + 1;
    }
    send_output_to_logcat();
    return node::Start(static_cast<int>(argv.size()), argv.data());
}
