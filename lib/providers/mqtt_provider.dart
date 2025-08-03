import 'package:flutter/foundation.dart';
import 'package:mqtt_client/mqtt_client.dart';
import 'package:mqtt_client/mqtt_server_client.dart';
import 'dart:convert';
import '../config/app_config.dart';
import 'auth_provider.dart';
import 'device_provider.dart';

class MqttProvider with ChangeNotifier {
  MqttServerClient? _client;
  AuthProvider? _authProvider;
  DeviceProvider? _deviceProvider;

  bool _isConnected = false;
  bool get isConnected => _isConnected;

  void updateAuth(AuthProvider authProvider) {
    _authProvider = authProvider;
    if (_authProvider?.isAuthenticated ?? false) {
      connect();
    } else {
      disconnect();
    }
  }

  void setDeviceProvider(DeviceProvider deviceProvider) {
    _deviceProvider = deviceProvider;
  }

  Future<void> connect() async {
    if (_client != null || _authProvider?.token == null) return;

    try {
      _client = MqttServerClient(
        AppConfig.mqttHost,
        'FlutterClient_${DateTime.now().millisecondsSinceEpoch}',
      );

      _client!.port = AppConfig.mqttPort;
      _client!.logging(on: kDebugMode);
      _client!.keepAlivePeriod = 60;
      _client!.autoReconnect = true;

      final connMessage = MqttConnectMessage()
          .withClientIdentifier(_client!.clientIdentifier)
          .startClean()
          .withWillQos(MqttQos.atLeastOnce);

      // Add authentication if configured
      if (AppConfig.mqttUsername.isNotEmpty) {
        connMessage.authenticateAs(
          AppConfig.mqttUsername,
          AppConfig.mqttPassword,
        );
      }

      _client!.connectionMessage = connMessage;

      await _client!.connect();

      if (_client!.connectionStatus!.state == MqttConnectionState.connected) {
        _isConnected = true;
        notifyListeners();

        _client!.subscribe('solar/+/status', MqttQos.atLeastOnce);
        _client!.subscribe('solar/+/online', MqttQos.atLeastOnce);

        _client!.updates!.listen(_handleMessage);

        debugPrint(
          'MQTT Connected to ${AppConfig.mqttHost}:${AppConfig.mqttPort}',
        );
      }
    } catch (e) {
      debugPrint('MQTT connection error: $e');
      _isConnected = false;
      notifyListeners();
    }
  }

  void _handleMessage(List<MqttReceivedMessage<MqttMessage>> messages) {
    for (final message in messages) {
      final topic = message.topic;
      final payload = MqttPublishPayload.bytesToStringAsString(
        (message.payload as MqttPublishMessage).payload.message,
      );

      debugPrint('MQTT Message - Topic: $topic, Payload: $payload');

      final topicParts = topic.split('/');
      if (topicParts.length >= 3) {
        final deviceId = topicParts[1];
        final messageType = topicParts[2];

        if (messageType == 'status') {
          try {
            final status = json.decode(payload);
            _deviceProvider?.updateDeviceStatus(deviceId, {
              'online': true,
              'relayState': status['relayState'],
              'wifiRSSI': status['wifiRSSI'],
              'uptime': status['uptime'],
              'freeHeap': status['freeHeap'],
            });
          } catch (e) {
            debugPrint('Error parsing status: $e');
          }
        } else if (messageType == 'online') {
          final isOnline = payload == 'true';
          _deviceProvider?.updateDeviceStatus(deviceId, {'online': isOnline});
        }
      }
    }
  }

  Future<void> publishCommand(
    String deviceId,
    String command,
    dynamic state,
  ) async {
    if (_client == null || !_isConnected) {
      debugPrint('MQTT not connected');
      return;
    }

    final topic = 'solar/$deviceId/command';
    final message = json.encode({'command': command, 'state': state});

    final builder = MqttClientPayloadBuilder();
    builder.addString(message);

    _client!.publishMessage(topic, MqttQos.atLeastOnce, builder.payload!);

    debugPrint('MQTT Published - Topic: $topic, Message: $message');
  }

  void disconnect() {
    _client?.disconnect();
    _client = null;
    _isConnected = false;
    notifyListeners();
  }

  @override
  void dispose() {
    disconnect();
    super.dispose();
  }
}
