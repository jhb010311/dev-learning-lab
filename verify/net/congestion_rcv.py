# "흐름 제어와 혼잡 제어" 대조의 받는 쪽(리눅스 컨테이너 안에서 python3로 실행). 받은 것은 곧바로 읽어 버리고,
# 수신 윈도는 TCP_WINDOW_CLAMP로 고정한다(인자: 바이트 수). 리눅스 6.x는 받은 세그먼트의 크기 비율(scaling_ratio)을 잴 때
# 윈도 상한을 받기 버퍼에 맞춰 다시 정하므로, 읽을 때마다 상한이 그대로인지 보고 달라졌으면 다시 건다.
import socket, sys, threading
clamp = int(sys.argv[1]); port = int(sys.argv[2])
ls = socket.socket(); ls.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
ls.setsockopt(socket.IPPROTO_TCP, socket.TCP_WINDOW_CLAMP, clamp)
ls.bind(('0.0.0.0', port)); ls.listen(16); print('LISTEN', clamp, flush=True)
def serve(c):
    n = 0; resets = 0
    while True:
        d = c.recv(1 << 20)
        if not d: break
        n += len(d)
        if c.getsockopt(socket.IPPROTO_TCP, socket.TCP_WINDOW_CLAMP) != clamp:
            c.setsockopt(socket.IPPROTO_TCP, socket.TCP_WINDOW_CLAMP, clamp); resets += 1
    print('CLOSED', n, 'resets', resets, flush=True); c.close()
while True:
    c, a = ls.accept(); threading.Thread(target=serve, args=(c,), daemon=True).start()
