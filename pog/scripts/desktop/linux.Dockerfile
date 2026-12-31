# Keep the glibc baseline shared with the standalone CLI on both architectures.
FROM almalinux:8@sha256:768bedc30fe0a536adb0a65d2eddb7caad364e514fbddd0ae9e026975f590342
RUN dnf -y --enablerepo=powertools --setopt=install_weak_deps=False install \
        ca-certificates gcc-toolset-12-gcc-c++ clang clang-devel make perl-core \
        cmake pkgconf-pkg-config libxkbcommon-x11-devel libxcb-devel libX11-devel \
        fontconfig-devel wayland-devel mesa-libgbm-devel mesa-libEGL-devel \
        alsa-lib-devel pipewire-devel libzstd-devel git python3 findutils && \
    dnf clean all
ENV PATH=/opt/rh/gcc-toolset-12/root/usr/bin:/rust/bin:/zig:/usr/local/bin:/usr/bin:/bin
