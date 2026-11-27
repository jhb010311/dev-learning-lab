// "시큐리티 필터 체인" 실습의 화면 코드를 그대로 설정 클래스로 만들어(SecurityScreenConfig.java) SecurityStdProbe와 함께 컴파일하고 실행한다.
// 사용: node verify/spring/security_std_run.js   → verify/spring/security_std_probe.out.txt
// 화면의 코드는 "설정 클래스 본문만 보임"이므로, 여기서 붙이는 것은 import와 클래스 선언뿐이다(@ConditionalOnProperty는 비교용 구성과 번갈아 띄우려고 붙인다).
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring', CP = L + '/libs/*;' + L + '/libs-oauth2/*';
const root = path.join(__dirname, '..', '..'), outDir = path.join(root, 'verify', 'out', 'security_std');
const code = load('security').code({});
const HEAD = ['import java.nio.charset.StandardCharsets;', 'import javax.crypto.SecretKey;', 'import javax.crypto.spec.SecretKeySpec;', 'import org.springframework.beans.factory.annotation.Value;',
  'import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;', 'import org.springframework.context.annotation.Bean;', 'import org.springframework.context.annotation.Configuration;',
  'import org.springframework.security.config.Customizer;', 'import org.springframework.security.config.annotation.web.builders.HttpSecurity;', 'import org.springframework.security.config.http.SessionCreationPolicy;',
  'import org.springframework.security.oauth2.jwt.JwtDecoder;', 'import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;', 'import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;',
  'import org.springframework.security.oauth2.server.resource.authentication.JwtGrantedAuthoritiesConverter;', 'import org.springframework.security.web.SecurityFilterChain;', '',
  '// security_std_run.js가 실습 파일(src/lessons/30_security.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.',
  '@Configuration', 'class SecurityScreenConfig {', '    // 화면의 filterChain은 std 구성에서만 빈이 되게, 같은 본문을 가진 안쪽 설정 클래스에 둔다', ''].join('\n');
// filterChain 메서드만 조건부 설정 클래스로 옮긴다(비교용 구성은 자기 filterChain을 쓴다). jwtDecoder와 jwtAuthenticationConverter는 그대로 둔다.
const parts = code.split('\n\n@Bean');
if (parts.length !== 3 || !/^@Bean\nSecurityFilterChain filterChain/.test(parts[0].replace(/^(\/\/[^\n]*\n)+/, ''))) throw new Error('화면 코드의 모양이 달라졌다');
const indent = (t, n) => t.split('\n').map(x => (x ? ' '.repeat(n) + x : x)).join('\n');
const src = HEAD + '    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "std")\n    static class Chain {\n' + indent(parts[0], 8) + '\n    }\n\n'
  + indent('@Bean @ConditionalOnProperty(name = "lab.variant", havingValue = "std")' + parts[1], 4) + '\n\n' + indent('@Bean @ConditionalOnProperty(name = "lab.variant", havingValue = "std")' + parts[2], 4) + '\n}\n';
fs.mkdirSync(outDir, { recursive: true });
const gen = path.join(root, 'verify', 'spring', 'src', 'SecurityScreenConfig.java');
fs.writeFileSync(gen, src);
const sha = crypto.createHash('sha256').update(code).digest('hex');
cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP, '-d', outDir, gen, path.join(root, 'verify', 'spring', 'src', 'SecurityStdProbe.java')], { stdio: 'inherit' });
cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', CP + ';' + outDir, 'SecurityStdProbe', path.join(root, 'verify', 'spring', 'security_std_probe.out.txt'), sha], { stdio: 'inherit' });
