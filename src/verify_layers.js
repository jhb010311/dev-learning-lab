Lab.verify({ layers: ['run', '열 가지 조합을 실제 리눅스 커널(6.18)의 TCP 연결로 보내고 tcpdump로 잡은 프레임에서 이더넷, IP, TCP 머리말과 조각 크기를 읽어 대조. TCP 옵션을 끄고(tcp_timestamps=0) 실행했고, 잡히지 않는 FCS 4바이트는 IEEE 802.3의 크기를 더함'] });
