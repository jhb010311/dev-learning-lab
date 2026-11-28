package shop;

// 할인 가격을 계산한다(예시로 만든 기능). 10% 할인. 1000원 미만은 할인하지 않는다.
public class Price {
    public static long discounted(long amount) {
        if (amount < 1000) return amount;
        return amount * 99 / 100;
    }
}
