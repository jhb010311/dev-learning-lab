package labconnpool;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

// connpool_run.js가 실습 파일(src/lessons/25_connpool.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
// 화면의 컨트롤러 메서드 두 가지(외부 API 호출이 있는 것, 없는 것)를 그대로 안쪽 클래스에 두고, 주소 두 개가 각각을 부른다.
@RestController
class ConnPoolScreen {
    @Autowired OrderService orderService;
    @Autowired DeliveryApi deliveryApi;

    @GetMapping("/ext/orders/{id}") OrderDto ext(@PathVariable("id") long id) { return new WithExt().get(id); }
    @GetMapping("/noext/orders/{id}") OrderDto noext(@PathVariable("id") long id) { return new NoExt().get(id); }

    class WithExt {
        OrderDto get(long id) {
            Order order = orderService.find(id);       // @Transactional, DB 작업 0.5초
            Delivery d = deliveryApi.track(order);     // 외부 API 2초 (DB 안 씀)
            return OrderDto.of(order, d);
        }
    }

    class NoExt {
        OrderDto get(long id) {
            Order order = orderService.find(id);       // @Transactional, DB 작업 0.5초
            return OrderDto.of(order);
        }
    }
}
