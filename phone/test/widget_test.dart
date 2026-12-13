import 'package:devos_phone/store.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('parses the pairing link the companion prints', () {
    final p = Pairing.parse('devos://pair?host=100.64.0.1&port=8790&token=0123456789abcdef0123456789abcdef');
    expect(p, isNotNull);
    expect(p!.base, 'http://100.64.0.1:8790');
    expect(Pairing.parse(p.toLink())!.token, p.token);
  });

  test('rejects anything else', () {
    expect(Pairing.parse('http://100.64.0.1:8790'), isNull);
    expect(Pairing.parse('devos://pair?host=x&port=8790&token=short'), isNull);
    expect(Pairing.parse(''), isNull);
  });
}
