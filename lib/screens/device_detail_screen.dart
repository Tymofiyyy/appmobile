// lib/screens/device_detail_screen.dart
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../models/device.dart';
import '../providers/device_provider.dart';

class DeviceDetailScreen extends StatelessWidget {
  final Device device;

  const DeviceDetailScreen({super.key, required this.device});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(device.name),
        backgroundColor: const Color(0xFF3B82F6),
        foregroundColor: Colors.white,
        actions: [
          if (device.isOwner)
            IconButton(
              icon: const Icon(Icons.share),
              onPressed: () => _showShareDialog(context),
            ),
        ],
      ),
      body: Consumer<DeviceProvider>(
        builder: (context, deviceProvider, _) {
          final currentDevice = deviceProvider.devices.firstWhere(
            (d) => d.deviceId == device.deviceId,
            orElse: () => device,
          );

          return SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // Status Card
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      children: [
                        Icon(
                          Icons.power_settings_new,
                          size: 64,
                          color: currentDevice.status?.relayState ?? false
                              ? const Color(0xFFFBBF24)
                              : Colors.grey,
                        ),
                        const SizedBox(height: 16),
                        Text(
                          currentDevice.status?.relayState ?? false
                              ? 'Увімкнено'
                              : 'Вимкнено',
                          style: const TextStyle(
                            fontSize: 24,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 16),
                        SizedBox(
                          width: double.infinity,
                          child: ElevatedButton(
                            onPressed: currentDevice.status?.online ?? false
                                ? () => context
                                      .read<DeviceProvider>()
                                      .toggleRelay(
                                        currentDevice.deviceId,
                                        currentDevice.status?.relayState ??
                                            false,
                                      )
                                : null,
                            style: ElevatedButton.styleFrom(
                              backgroundColor:
                                  currentDevice.status?.relayState ?? false
                                  ? Colors.red
                                  : const Color(0xFF10B981),
                              padding: const EdgeInsets.symmetric(vertical: 16),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(8),
                              ),
                            ),
                            child: Text(
                              currentDevice.status?.relayState ?? false
                                  ? 'Вимкнути'
                                  : 'Увімкнути',
                              style: const TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                // Info Card
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Інформація про пристрій',
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 16),
                        _InfoRow(
                          label: 'ID пристрою',
                          value: currentDevice.deviceId,
                        ),
                        _InfoRow(label: 'Назва', value: currentDevice.name),
                        _InfoRow(
                          label: 'Статус',
                          value: currentDevice.status?.online ?? false
                              ? 'Онлайн'
                              : 'Офлайн',
                          valueColor: currentDevice.status?.online ?? false
                              ? Colors.green
                              : Colors.red,
                        ),
                        if (currentDevice.status?.online ?? false) ...[
                          _InfoRow(
                            label: 'WiFi сигнал',
                            value: '${currentDevice.status?.wifiRSSI ?? 0} dBm',
                          ),
                          _InfoRow(
                            label: 'Час роботи',
                            value: _formatUptime(
                              currentDevice.status?.uptime ?? 0,
                            ),
                          ),
                          _InfoRow(
                            label: 'Вільна пам\'ять',
                            value: _formatMemory(
                              currentDevice.status?.freeHeap ?? 0,
                            ),
                          ),
                        ],
                        _InfoRow(
                          label: 'Додано',
                          value: _formatDate(currentDevice.addedAt),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  void _showShareDialog(BuildContext context) {
    final emailController = TextEditingController();

    showDialog(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Поділитися пристроєм'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'Введіть email користувача, якому хочете надати доступ',
              style: TextStyle(fontSize: 14),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: emailController,
              decoration: const InputDecoration(
                labelText: 'Email',
                hintText: 'user@example.com',
                border: OutlineInputBorder(),
              ),
              keyboardType: TextInputType.emailAddress,
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Скасувати'),
          ),
          TextButton(
            onPressed: () async {
              final email = emailController.text.trim();
              if (email.isNotEmpty) {
                Navigator.pop(context);

                final success = await context
                    .read<DeviceProvider>()
                    .shareDevice(device.deviceId, email);

                if (context.mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(
                      content: Text(
                        success ? 'Доступ надано' : 'Помилка надання доступу',
                      ),
                      backgroundColor: success ? Colors.green : Colors.red,
                    ),
                  );
                }
              }
            },
            child: const Text('Поділитися'),
          ),
        ],
      ),
    );
  }

  String _formatUptime(int seconds) {
    final hours = seconds ~/ 3600;
    final minutes = (seconds % 3600) ~/ 60;

    if (hours > 0) {
      return '${hours}г ${minutes}хв';
    }
    return '${minutes}хв';
  }

  String _formatMemory(int bytes) {
    final kb = bytes / 1024;
    return '${kb.toStringAsFixed(1)} KB';
  }

  String _formatDate(DateTime date) {
    return '${date.day.toString().padLeft(2, '0')}.${date.month.toString().padLeft(2, '0')}.${date.year}';
  }
}

class _InfoRow extends StatelessWidget {
  final String label;
  final String value;
  final Color? valueColor;

  const _InfoRow({required this.label, required this.value, this.valueColor});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: TextStyle(color: Colors.grey[600], fontSize: 14)),
          Text(
            value,
            style: TextStyle(
              fontWeight: FontWeight.w500,
              color: valueColor,
              fontSize: 14,
            ),
          ),
        ],
      ),
    );
  }
}
