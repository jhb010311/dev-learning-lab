package shop;

import static org.junit.jupiter.api.Assertions.assertEquals;
import org.junit.jupiter.api.Test;

class PriceTest {
    @Test
    void tenPercentOff() {
        assertEquals(9000, Price.discounted(10000));
    }
}
