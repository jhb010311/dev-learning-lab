import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.context.annotation.ImportCandidates;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.annotation.MergedAnnotation;
import org.springframework.core.annotation.MergedAnnotations;

// "스프링 부트 자동 설정" 실습의 애플리케이션(shop.ShopApplication)을 띄우고, 어떤 빈이 누구 손으로 등록됐는지 적는다.
// autoconf_run.js가 화면의 구성(의존성, application.yml, MyConfig)마다 클래스패스를 달리해 컨테이너에서 한 번씩 실행한다. 인자로 --debug를 주어
// 스프링 부트가 조건 평가 보고서(CONDITIONS EVALUATION REPORT)를 찍게 하고, 그 보고서는 autoconf_run.js가 표준 출력에서 읽는다.
// 이 클래스는 shop 패키지 밖(기본 패키지)에 있어 컴포넌트 스캔에 걸리지 않고, 웹·JPA 라이브러리가 없는 클래스패스에서도 돌도록 그쪽 타입은 이름으로만 찾는다.
public class AutoconfProbe {
    static final String[] TYPES = { "org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory", "org.springframework.web.servlet.DispatcherServlet", "tools.jackson.databind.json.JsonMapper",
        "javax.sql.DataSource", "jakarta.persistence.EntityManagerFactory", "org.springframework.transaction.PlatformTransactionManager", "shop.OrderRepository" };

    public static void main(String[] args) throws Exception {
        // 자동 설정 후보 목록: 클래스패스의 jar마다 들어 있는 META-INF/spring/...AutoConfiguration.imports를 스프링 부트가 모으는 방법 그대로 모은다
        List<String> cand = new ArrayList<>();
        String jpaAfter = "-";
        for (String n : ImportCandidates.load(AutoConfiguration.class, AutoconfProbe.class.getClassLoader())) {
            cand.add(simple(n));
            // JPA 자동 설정이 어느 자동 설정 뒤에 평가되게 돼 있는지(@AutoConfiguration의 after)
            if (n.endsWith(".HibernateJpaAutoConfiguration")) {
                MergedAnnotation<AutoConfiguration> a = MergedAnnotations.from(Class.forName(n)).get(AutoConfiguration.class);
                List<String> after = new ArrayList<>();
                for (Class<?> c : a.getClassArray("after")) after.add(c.getSimpleName());
                for (String s : a.getStringArray("afterName")) after.add(simple(s));
                jpaAfter = String.join(",", after);
            }
        }
        System.out.println("CANDIDATES " + cand.size() + " " + String.join(",", cand));
        System.out.println("JPA_AFTER " + jpaAfter);
        ConfigurableApplicationContext ctx;
        try { ctx = SpringApplication.run(Class.forName("shop.ShopApplication"), args); }
        catch (Throwable e) {
            List<String> chain = new ArrayList<>();
            for (Throwable t = e; t != null && chain.size() < 12; t = t.getCause()) chain.add(t.getClass().getSimpleName());
            Throwable root = e; while (root.getCause() != null) root = root.getCause();
            System.out.println("PROBE started=false|boot=" + SpringBootVersion.getVersion() + "|chain=" + String.join(" < ", chain) + "|root=" + root.getClass().getName() + ": " + String.valueOf(root.getMessage()).replace('\n', ' ').replace('|', '/'));
            return;
        }
        StringBuilder o = new StringBuilder("PROBE started=true|boot=" + SpringBootVersion.getVersion() + "|context=" + ctx.getClass().getSimpleName() + "|port=" + ctx.getEnvironment().getProperty("local.server.port"));
        for (String type : TYPES) {
            String shortName = type.substring(type.lastIndexOf('.') + 1); Class<?> c;
            try { c = Class.forName(type, false, AutoconfProbe.class.getClassLoader()); } catch (ClassNotFoundException | NoClassDefFoundError e) { o.append("|").append(shortName).append("=no-class"); continue; }
            List<String> beans = new ArrayList<>();
            for (String name : ctx.getBeanNamesForType(c, true, false)) {
                BeanDefinition bd = ctx.getBeanFactory().containsBeanDefinition(name) ? ctx.getBeanFactory().getBeanDefinition(name) : null;
                // 어느 설정 클래스의 어느 @Bean 메서드가 만든 빈인가. 팩토리 메서드가 없으면(컴포넌트 스캔, 리포지토리 등) 빈 정의의 클래스 이름
                String from = bd == null ? "?" : bd.getFactoryMethodName() != null ? simple(bd.getFactoryBeanName() != null ? ctx.getBeanFactory().getType(bd.getFactoryBeanName()).getName() : String.valueOf(bd.getBeanClassName())) + "#" + bd.getFactoryMethodName() : simple(String.valueOf(bd.getBeanClassName()));
                Object bean = ctx.getBean(name); String extra = "";
                if (bean instanceof javax.sql.DataSource ds) {
                    try (Connection cn = ds.getConnection()) { extra = "," + cn.getMetaData().getDatabaseProductName() + "," + cn.getMetaData().getURL(); } catch (Exception e) { extra = ",connect-failed:" + e.getClass().getSimpleName(); }
                }
                beans.add(name + "(" + simple(bean.getClass().getName()).replaceAll("\\$\\$.*", "") + "<-" + from + extra + ")");
            }
            o.append("|").append(shortName).append("=").append(beans.isEmpty() ? "none" : String.join(";", beans));
        }
        // 내장 서버가 떴으면 화면의 기본 포트 8080으로 실제 요청을 보내 본다(컨트롤러가 없으므로 DispatcherServlet이 404를 돌려주는 것이 정상)
        String http = "-";
        if (ctx.getEnvironment().getProperty("local.server.port") != null) {
            try { HttpResponse<String> r = HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create("http://localhost:8080/")).build(), HttpResponse.BodyHandlers.ofString()); http = String.valueOf(r.statusCode()); }
            catch (Exception e) { http = "failed:" + e.getClass().getSimpleName(); }
        }
        System.out.println(o + "|http8080=" + http);
        ctx.close();
    }
    static String simple(String n) { return n.substring(n.lastIndexOf('.') + 1); }
}
