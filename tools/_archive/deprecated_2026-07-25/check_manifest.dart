import 'dart:io';
import 'dart:convert';
import 'package:archive/archive.dart';

void main(List<String> args) {
  final path = args.isNotEmpty
      ? args[0]
      : r'D:\VScodeWorkspace\loy_pack_workspace\releases\loy_showdown_v1_1.0.1.zip';
  final bytes = File(path).readAsBytesSync();
  final archive = ZipDecoder().decodeBytes(bytes);
  for (final f in archive) {
    if (f.name == 'manifest.json') {
      final json = jsonDecode(utf8.decode(f.content as List<int>))
          as Map<String, dynamic>;
      final encoder = JsonEncoder.withIndent('  ');
      print(encoder.convert(json));
      return;
    }
  }
  print('manifest.json not found in ZIP');
  print('Files in ZIP:');
  for (final f in archive) {
    print('  ${f.name} (${f.isFile ? "file" : "dir"})');
  }
}