package shop;

// 할인 가격을 계산한다(예시로 만든 기능). 10% 할인.
public class Price {
    public static long discounted(long amount) {
        return amount * 90 / 100;
    }
}
