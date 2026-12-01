#include "device.h"

#include "virtual_device.h"

#if defined(UDAC_HAVE_WASAPI)
std::unique_ptr<udac::IDeviceBackend> createWasapiBackend();
#endif
#if defined(UDAC_HAVE_ASIO)
std::unique_ptr<udac::IDeviceBackend> createAsioBackend(const std::string& sdkInclude);
#endif

namespace udac {

std::vector<std::unique_ptr<IDeviceBackend>> createBackends() {
  std::vector<std::unique_ptr<IDeviceBackend>> out;
#if defined(UDAC_HAVE_WASAPI)
  out.push_back(createWasapiBackend());
#endif
#if defined(UDAC_HAVE_ASIO)
  out.push_back(createAsioBackend(""));
#endif
  // The virtual backend is always last (fallback) and always present.
  out.push_back(std::make_unique<VirtualBackend>());
  return out;
}

std::vector<DeviceInfo> enumerateAllDevices() {
  std::vector<DeviceInfo> all;
  for (auto& b : createBackends()) {
    for (auto& d : b->enumerate()) all.push_back(std::move(d));
  }
  return all;
}

}  // namespace udac
