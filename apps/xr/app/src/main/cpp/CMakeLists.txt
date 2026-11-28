cmake_minimum_required(VERSION 3.22.1)
project(modplay_v8 CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(MODPLAY_V8)
    add_library(modplay_v8 SHARED v8_jni.cpp module_loader.cpp spatial_bus_mixer.cpp)
    target_compile_definitions(modplay_v8 PRIVATE MODPLAY_V8=1 V8_COMPRESS_POINTERS=1)
    target_include_directories(modplay_v8 PRIVATE ${V8_INCLUDE})
    target_compile_options(modplay_v8 PRIVATE
        $<$<CONFIG:Release>:-O3 -flto -fno-math-errno -fvisibility=hidden>
    )
    target_link_options(modplay_v8 PRIVATE $<$<CONFIG:Release>:-flto>)
    if(ANDROID_ABI STREQUAL "arm64-v8a")
        target_compile_options(modplay_v8 PRIVATE -march=armv8-a+simd)
    endif()
    target_link_libraries(modplay_v8 PRIVATE ${V8_LIB} android log z)
else()
    add_library(modplay_v8 SHARED stub_jni.cpp)
    target_link_libraries(modplay_v8 PRIVATE android log)
endif()

target_link_options(modplay_v8 PRIVATE "-Wl,-z,max-page-size=16384")
